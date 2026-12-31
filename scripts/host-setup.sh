#!/usr/bin/env bash
#
# Corellia — set up a server from the server itself, for when there is no SSH
# key at hand to run scripts/deploy.sh from elsewhere. Paste into a root shell:
#
#   curl -fsSL https://raw.githubusercontent.com/kmazanec/corellia/main/scripts/host-setup.sh | bash -s corellia.example.com
#
# It looks at the host, says what it would do, and asks before changing anything.
# It then starts the fleet (docs/deploy.md §9) from the published images, with
# secrets generated here, and adds the domain to the host's own Caddy (§10).
# Model keys and GitHub access are set up afterwards, in the console.
#
# Running it again upgrades to the newest published images and keeps the .env.
#
# Environment:
#   DEPLOY_DIR           where compose.deploy.yaml and .env live (/opt/corellia)
#   CORELLIA_OWNER       GitHub owner of the repo and its images (kmazanec)
#   CORELLIA_TAG         image tag to run (default: whatever `latest` is now, pinned)
#   CORELLIA_WORKER_ORGS GitHub owners whose repos may share this host's workers;
#                        first setup only (default: CORELLIA_OWNER)
#   ASSUME_YES=1         do not ask

set -euo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/opt/corellia}"
OWNER="${CORELLIA_OWNER:-kmazanec}"
ENV_FILE="${DEPLOY_DIR}/.env"
CONTAINER_UID=1001
MIN_FREE_GB=8

say() { printf '%s\n' "$*"; }
die() { printf 'host-setup: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# The value of a setting in the host's .env, or nothing.
setting() { sed -n "s/^$1=//p" "${ENV_FILE}" 2>/dev/null | tail -n 1; }

# Replace a setting in .env, or add it.
set_setting() {
  local rest
  rest="$(grep -v "^$1=" "${ENV_FILE}" || true)"
  (umask 077 && printf '%s\n%s=%s\n' "${rest}" "$1" "$2" >"${ENV_FILE}.new")
  mv "${ENV_FILE}.new" "${ENV_FILE}"
}

port_taken() { [[ -n "$(ss -ltnH "sport = :$1")" ]]; }

free_port() {
  local port="$1"
  while port_taken "${port}"; do port=$((port + 1)); done
  printf '%s' "${port}"
}

# 120 random bits in lower-case letters and digits that are hard to confuse,
# grouped, because it may have to be read off a screen and typed.
readable_token() {
  local raw
  raw="$(openssl rand 64 | tr -dc 'a-hjkmnp-z2-9' | head -c 24 || true)"
  while [[ "${#raw}" -lt 24 ]]; do
    raw="$(printf '%s%s' "${raw}" "$(openssl rand 64 | tr -dc 'a-hjkmnp-z2-9')" | head -c 24)"
  done
  sed -E 's/(.{4})/\1-/g; s/-$//' <<<"${raw}"
}

# ── Look ─────────────────────────────────────────────────────────────────────

# Sets CADDY to `service` (one this script can edit), `container`, or `none`,
# and for a service CADDYFILE and CADDY_USER.
find_caddy() {
  CADDY=none CADDYFILE="" CADDY_USER="" CADDY_CONTAINER=""
  if have systemctl && systemctl is-active --quiet caddy; then
    CADDY=service
    CADDYFILE="$(systemctl show caddy -p ExecStart --value | grep -oE -- '--config[ =][^ ;]+' | head -n 1 | sed -E 's/--config[ =]//' || true)"
    CADDYFILE="${CADDYFILE:-/etc/caddy/Caddyfile}"
    CADDY_USER="$(systemctl show caddy -p User --value)"
    CADDY_USER="${CADDY_USER:-root}"
    return
  fi
  if have docker; then
    CADDY_CONTAINER="$(docker ps --format '{{.Names}} {{.Image}}' | awk 'tolower($0) ~ /caddy/ && !seen++ {print $1}')"
    [[ -z "${CADDY_CONTAINER}" ]] || CADDY=container
  fi
}

site_present() { grep -qE "(^|[^A-Za-z0-9.-])${DOMAIN//./\\.}([^A-Za-z0-9.-]|\$)" "${CADDYFILE}"; }

look() {
  [[ "$(id -u)" -eq 0 ]] || die "run this as root (put sudo before bash)"
  for tool in curl openssl ss; do have "${tool}" || die "${tool} is missing on this host"; done
  [[ "$(uname -m)" == x86_64 ]] || die "the published images are for x86-64; this host is $(uname -m)"

  find_caddy
  PUBLIC_IP="$(curl -4fsS -m 10 https://api.ipify.org || true)"
  DOMAIN_IP="$(getent ahostsv4 "${DOMAIN}" | awk 'NR==1 {print $1}' || true)"
  FREE_GB="$(df -BG --output=avail /var | tail -n 1 | tr -dc 0-9)"
  MEM_MB="$(awk '/MemAvailable/ {print int($2 / 1024)}' /proc/meminfo)"
}

describe() {
  say ""
  say "This server: ${PUBLIC_IP:-address unknown}, ${FREE_GB} GB disk and ${MEM_MB} MB memory free"
  if [[ -z "${DOMAIN_IP}" ]]; then
    say "DNS:         ${DOMAIN} has no address yet"
  elif [[ "${DOMAIN_IP}" == "${PUBLIC_IP}" ]]; then
    say "DNS:         ${DOMAIN} points here"
  else
    say "DNS:         ${DOMAIN} points at ${DOMAIN_IP}, not here yet"
  fi
  case "${CADDY}" in
    service) say "Caddy:       system service, ${CADDYFILE}" ;;
    container) say "Caddy:       in the container ${CADDY_CONTAINER}" ;;
    none) say "Caddy:       not found running" ;;
  esac
  say ""
  say "It will:"
  have docker || say "  - install Docker from get.docker.com"
  if [[ -f "${ENV_FILE}" ]]; then
    say "  - upgrade the Corellia in ${DEPLOY_DIR}, keeping its settings"
  else
    say "  - start Corellia from ${DEPLOY_DIR}, reachable only from this server"
  fi
  if [[ "${CADDY}" != service ]]; then
    say "  - leave Caddy alone, and say what to add to it"
  elif site_present; then
    say "  - leave Caddy alone: it already mentions ${DOMAIN}"
  else
    say "  - back up ${CADDYFILE}, add ${DOMAIN} at its end, and reload Caddy"
  fi
  say ""
  if [[ "${FREE_GB}" -lt "${MIN_FREE_GB}" ]]; then die "needs ${MIN_FREE_GB} GB of free disk"; fi
  if [[ "${MEM_MB}" -lt 1500 ]]; then say "Memory is short: it idles at 500 MB, and a job needs more."; fi
}

confirm() {
  [[ "${ASSUME_YES:-}" != 1 ]] || return 0
  local answer
  read -r -p "Go ahead? [y/N] " answer </dev/tty || die "no terminal to ask on; set ASSUME_YES=1"
  [[ "${answer}" == [yY]* ]] || die "nothing was changed"
}

# ── Run the fleet ────────────────────────────────────────────────────────────

# Sets TAG and REVISION to one published build, so both images and the compose
# file come from the same commit and a later rollback has a tag to name.
choose_build() {
  local image="ghcr.io/${OWNER}/corellia:${CORELLIA_TAG:-latest}"
  say "Fetching ${image} …"
  docker pull -q "${image}" >/dev/null
  REVISION="$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "${image}")"
  [[ -n "${REVISION}" ]] || die "${image} does not say which commit it was built from"
  TAG="${CORELLIA_TAG:-sha-${REVISION:0:7}}"
}

write_env() {
  local password
  password="$(openssl rand -hex 24)"
  (umask 077 && cat >"${ENV_FILE}" <<ENV
FRONT_DOOR_TOKEN=$(readable_token)
CORELLIA_SECRET_KEY=$(openssl rand -base64 32)
CORELLIA_PUBLIC_URL=https://${DOMAIN}
POSTGRES_USER=postgres
POSTGRES_PASSWORD=${password}
DATABASE_URL=postgres://postgres:${password}@postgres:5432/postgres
HOST_PORT=$(free_port 8080)
CONSOLE_HOST_PORT=$(free_port 8090)
TARGET_REPO_PATH=${DEPLOY_DIR}/workspace
CORELLIA_WORKERS=0
CORELLIA_MANAGED_WORKERS=1
CORELLIA_WORKER_ORGS=${CORELLIA_WORKER_ORGS:-${OWNER}}
ENV
  )
}

start_fleet() {
  have docker || curl -fsSL https://get.docker.com | sh
  docker compose version >/dev/null 2>&1 || die "this Docker has no compose plugin; install docker-compose-plugin"
  choose_build

  mkdir -p "${DEPLOY_DIR}/workspace"
  # The daemon mounts this; without it compose would mount DEPLOY_DIR and its .env.
  chown "${CONTAINER_UID}:${CONTAINER_UID}" "${DEPLOY_DIR}/workspace"
  [[ -f "${ENV_FILE}" ]] || write_env
  set_setting CORELLIA_IMAGE "ghcr.io/${OWNER}/corellia:${TAG}"
  set_setting CORELLIA_CONSOLE_IMAGE "ghcr.io/${OWNER}/corellia-console:${TAG}"

  cd "${DEPLOY_DIR}"
  curl -fsSL "https://raw.githubusercontent.com/${OWNER}/corellia/${REVISION}/compose.deploy.yaml" -o compose.deploy.yaml.new
  mv compose.deploy.yaml.new compose.deploy.yaml
  say "Starting Corellia ${TAG} …"
  docker compose -f compose.deploy.yaml --profile fleet pull -q
  docker compose -f compose.deploy.yaml --profile fleet up -d --wait --wait-timeout 180 --quiet-pull \
    || die "it did not start; see: cd ${DEPLOY_DIR} && docker compose -f compose.deploy.yaml --profile fleet logs"
  CONSOLE_PORT="$(setting CONSOLE_HOST_PORT)"
  CONSOLE_PORT="${CONSOLE_PORT:-8090}"
  curl -fsS -o /dev/null "http://127.0.0.1:${CONSOLE_PORT}/api/health" || die "the console does not answer on port ${CONSOLE_PORT}"
}

# ── Put it on the web ────────────────────────────────────────────────────────

site_block() {
  cat <<SITE
${DOMAIN} {
	reverse_proxy ${1}
}

www.${DOMAIN} {
	redir https://${DOMAIN}{uri} permanent
}
SITE
}

# As the user Caddy runs as: validating opens the log files the config names, and
# any that root created Caddy could no longer write to.
caddy_accepts() { runuser -u "${CADDY_USER}" -- caddy validate --config "${CADDYFILE}" --adapter caddyfile >/dev/null 2>&1; }

# Adds the site to the host's Caddy. False, with the file as it was, if it cannot.
add_site() {
  local backup
  caddy_accepts || { say "Caddy does not accept ${CADDYFILE} as it stands, so it was left alone."; return 1; }
  backup="${CADDYFILE}.before-corellia-$(date +%Y%m%d-%H%M%S)"
  cp -p "${CADDYFILE}" "${backup}"
  printf '\n%s\n' "$(site_block "127.0.0.1:${CONSOLE_PORT}")" >>"${CADDYFILE}"
  if caddy_accepts && systemctl reload caddy; then
    say "Caddy serves ${DOMAIN}. The file as it was: ${backup}"
    return
  fi
  cat "${backup}" >"${CADDYFILE}"
  systemctl reload caddy || true
  say "Caddy did not take the new site. ${CADDYFILE} is back as it was."
  return 1
}

put_on_web() {
  if [[ "${CADDY}" == service ]] && site_present; then return; fi
  if [[ "${CADDY}" == service ]] && add_site; then return; fi
  say ""
  if [[ "${CADDY}" == container ]]; then
    say "Still to do: Caddy runs in the container ${CADDY_CONTAINER}, so its site is yours to add (docs/deploy.md §10)."
    say "Its networks: $(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "${CADDY_CONTAINER}")"
    say "Its config:   $(docker inspect -f '{{range .Mounts}}{{.Source}}:{{.Destination}} {{end}}' "${CADDY_CONTAINER}")"
    return
  fi
  say "Still to do: add this to the Caddyfile and reload Caddy."
  site_block "127.0.0.1:${CONSOLE_PORT}"
}

report() {
  say ""
  say "Corellia ${TAG} is running."
  [[ "${DOMAIN_IP}" == "${PUBLIC_IP}" ]] || say "Point the A records of ${DOMAIN} and www.${DOMAIN} at ${PUBLIC_IP:-this server}."
  say ""
  say "  Open:           https://${DOMAIN}"
  say "  Operator token: $(setting FRONT_DOOR_TOKEN)"
  say ""
  say "Keep a copy of CORELLIA_SECRET_KEY from ${ENV_FILE} off this server."
}

main() {
  DOMAIN="${1:-}"
  [[ "${DOMAIN}" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || die "name the domain, for example: bash -s corellia.example.com"
  look
  describe
  confirm
  start_fleet
  put_on_web
  report
}

main "$@"
