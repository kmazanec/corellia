---
type: reference
title: Deploying and operating the factory in the cloud
description: Ops runbook for running the Corellia daemon, or the fleet (control plane plus queue workers), on a remote host — GHCR image delivery, one-command SSH deploy, state placement and backup/restore, host secrets provisioning, restart/upgrade/rollback, target-repo landing, and observability.
tags: [reference, deploy, ops, runbook, ghcr, ci, docker, compose, lifecycle, backup, rollback, fleet, worker, operator-console]
timestamp: 2026-09-24T00:00:00-05:00
---

# Deploying and operating the factory in the cloud

This runbook covers running the Corellia daemon as a long-lived service on a
**remote host** — the whole path from a merged commit to a running, restartable,
upgradeable, rollback-able daemon with its state persisted and its secrets
provisioned. See ADR-045 for the design and its alternatives.

For the **local** build → up → smoke → down loop, see
[`container.md`](container.md) — this document assumes it and does not repeat it.

## The path at a glance

```
commit ─► CI (build-image.yml) ─► GHCR image ─► scripts/deploy.sh ─► remote host
          npm test + buildx        ghcr.io/         SSH: pull tag,      daemon + postgres
          push to GHCR             <owner>/corellia  recreate, verify    from compose.deploy.yaml
```

Delivery produces a **known-good artifact** (a pinned GHCR image tag). The remote
host never builds from source — it pulls that artifact and runs it.

## 1. Delivery — CI builds and pushes to GHCR

`.github/workflows/build-image.yml` runs on every push/PR:

- **`test` job** — `npm ci && npm test` (lint + typecheck + vitest). This is the
  repo's CI; it gates the image build.
- **`build-push` job** — builds the Dockerfile `runtime` target with buildx and
  GitHub Actions layer caching, then pushes to
  `ghcr.io/<owner>/corellia`. Tags:
  - `latest` — main only.
  - `sha-<short>` — every push (the **pinnable, immutable** ref to deploy).
  - semver (`1.2.3`, `1.2`) — on `v*` tags.

  Pushes happen only off `main` and version tags; pull-request builds validate
  but never publish. Auth is the workflow's own `GITHUB_TOKEN` with
  `packages: write` — no PAT to manage.

Confirm an image landed:

```bash
# On any machine logged in to GHCR:
docker pull ghcr.io/<owner>/corellia:sha-<short>
```

**Deploy pinned `sha-<short>` or a semver tag, not `latest`** — a pinned tag is
what makes rollback (§5) meaningful.

## 2. First-time host setup

A target host needs only Docker (Engine + compose v2) and an SSH login. It needs
**no source checkout and never builds an image.**

1. **Create the deploy dir** (default `/opt/corellia`; override with `DEPLOY_DIR`):

   ```bash
   ssh user@host 'sudo mkdir -p /opt/corellia && sudo chown "$USER" /opt/corellia'
   ```

2. **Provision the host `.env`** — see §4. Secrets live only on the host.

3. **Land the target repo** — see §6.

The compose file (`compose.deploy.yaml`) is copied by the deploy script; you do
not place it by hand.

### From the server itself, in one command

With no SSH key at hand, for example from the provider's web console, run this in
a root shell on the server:

```bash
curl -fsSL https://raw.githubusercontent.com/<owner>/corellia/main/scripts/host-setup.sh | bash -s corellia.example.com
```

It shows what it found and what it would do, and asks before changing anything.
Then it installs Docker if there is none, generates the `.env` (§4), starts the
fleet with one `managed-worker` for `<owner>`'s repos (§9), and adds the domain to
the host's Caddy if that runs as a system service (§10). It picks other loopback
ports when 8080 or 8090 are in use, and puts the Caddyfile back if Caddy refuses
the change. For a Caddy in a container it says what is left to do.

No key is asked for. It ends with the console's address and the operator token;
the GitHub App, the orgs' model keys, and the repos are then set up in the console
(§10). For orgs to run on the host's own model key, add `OPENROUTER_API_KEY` to the
`.env` and run the command again.

Running it again upgrades to the newest published images and keeps the settings.
`scripts/deploy.sh --fleet` (§3) works on the same directory. If the ports were
moved, it reads them from the `.env`.

## 3. Deploy / upgrade — one command

From a checkout of this repo (the script only needs `compose.deploy.yaml` and
your SSH access):

```bash
DEPLOY_HOST=user@host scripts/deploy.sh sha-<short>
```

`scripts/deploy.sh`:

1. Copies `compose.deploy.yaml` to `DEPLOY_DIR` on the host (idempotent).
2. Confirms the host `.env` exists (refuses to run without it — secrets never
   travel from your machine).
3. Pulls the pinned image ref `ghcr.io/<owner>/corellia:<tag>` on the host.
4. Recreates the stack with `docker compose up -d`. Compose sends **SIGTERM** to
   the old daemon, which **preserves every in-flight worktree before exiting**
   (ADR-026 preserve-don't-await) — a deploy never abandons in-flight work.
5. Verifies `GET /status` returns **200**, using the bearer token read from the
   host-side `.env` (never printed or transmitted from your machine). Retries for
   ~60 s to let the fresh container and Postgres come up.

The GHCR owner is parsed from `git remote get-url origin`; override with
`CORELLIA_OWNER`. The host must be logged in to GHCR if the image is private
(`docker login ghcr.io`).

## 4. Secrets provisioning on the host (ADR-012)

**No secret is ever baked into the image or committed.** Everything is read from a
host-side `.env`; Postgres is given only its own `POSTGRES_*` settings from it.
Provision it out-of-band:

```bash
# Build the host .env from the template, fill in real values locally, then ship
# it over SSH into the deploy dir (never into the repo, never into the image).
cp .env.example /tmp/corellia.env
$EDITOR /tmp/corellia.env          # fill FRONT_DOOR_TOKEN, OPENROUTER_API_KEY,
                                   # GITHUB_TOKEN, DATABASE_URL, POSTGRES_*, etc.
scp /tmp/corellia.env user@host:/opt/corellia/.env
ssh user@host 'chmod 600 /opt/corellia/.env'
rm /tmp/corellia.env               # don't leave a plaintext copy lying around
```

Required for a real remote run (see `.env.example` for the full annotated set):

- `FRONT_DOOR_TOKEN` — bearer token for every webhook request (daemon exits 1 if
  unset). Generate: `openssl rand -hex 32`.
- `OPENROUTER_API_KEY` — enables the live engine; without it the daemon runs but
  rejects commissions (null engine).
- `DATABASE_URL` — **must** point at host `postgres` (the compose service name),
  e.g. `postgres://postgres:<pw>@postgres:5432/postgres`.
- `POSTGRES_USER` / `POSTGRES_PASSWORD` — the password **must** match `DATABASE_URL`.
- `GITHUB_TOKEN` — git auth for the target repo (clone/push/PR).
- `TARGET_REPO_PATH` — host path to the mounted target repo (§6).
- `CORELLIA_EMBEDDINGS_MODEL` (optional) — lets leaves search the target repo by
  meaning. Text from the repo is then sent to the embedding endpoint (OpenRouter
  unless `CORELLIA_EMBEDDINGS_BASE_URL` says otherwise); see ADR-057 first.
- `CORELLIA_KNOWLEDGE` (optional) — `off` makes the daemon and the workers plan
  without reading a repo first. On by default: the first job in a part of a repo
  reads it, using at most a third of that job's spend ceiling, and later jobs on the
  same repo reuse what it learned, on any worker sharing the database (ADR-065). The
  job's log says `mapping the repo first` when it does.
- `HOST_PORT` (optional; published on loopback only, see §10); `FACTORY_REPO_SLUG` +
  `STANDING_BUDGET_JSON` + `STANDING_SPEND_CEILING_USD` (optional: the improvement
  loop, ADR-027; for the fleet see §9).

To **rotate** a secret: edit the host `.env`, then re-run `scripts/deploy.sh`
(or `docker compose -f compose.deploy.yaml up -d` on the host) to recreate the
containers with the new value.

## 5. State placement, backup & restore

The factory's durable memory is the **event log**, plus the git **worktrees** the
engine creates in the target repo. Both must survive container replacement.

### Event log

Two substrates, selected by `buildStore()` (`src/daemon/config.ts`):

- **Postgres (recommended for a deployed factory)** — set `DATABASE_URL`. State
  lives in the named Docker volume **`corellia-pgdata`**, which persists across
  `docker compose down` (but is wiped by `down -v`). This is the default in
  `compose.deploy.yaml`.
- **JSONL** — no `DATABASE_URL`; the log is a file at `CORELLIA_EVENTS_PATH`
  (default `out/events.jsonl` inside the container). For persistence you must
  mount a host path to that location. Postgres is preferred remotely because the
  volume story is cleaner and the store is concurrency-safe.

Losing this is data loss — it is the factory's memory.

The embedding cache is not: `corellia_region_vectors` in Postgres, or
`.corellia/semantic-index/` in the target repo without it. Either can be dropped
at any time and is rebuilt, at the provider's price, by the searches that need it.
With `DATABASE_URL` set, every memory layer lives in Postgres, so all workers
share one memory. Without it, type and global memory sit in a second JSONL log
(`CORELLIA_SHARED_LOG`, default `out/_shared/memory.jsonl`) that needs the same
care. Setting `CORELLIA_SHARED_LOG` beside `DATABASE_URL` keeps those two layers
in that file (ADR-049, ADR-060).

Memory needs an operator now and then:

- `corellia memory` lists what is remembered; `--retired` lists what is gone and
  why.
- `corellia memory conflicts` lists contradictions waiting on a person, and
  `corellia memory resolve <id> --keep candidate|existing --by <name>` settles one.
- `corellia consolidate --list` says which namespaces have gathered enough to
  merge, and `corellia consolidate` merges them. It calls the model, so it needs
  `OPENROUTER_API_KEY`, and runs each namespace under a $1 ceiling. Nothing
  schedules it.

**Backup (Postgres volume):**

```bash
ssh user@host 'cd /opt/corellia && docker compose -f compose.deploy.yaml exec -T postgres \
  pg_dump -U "$POSTGRES_USER" postgres' > corellia-$(date +%Y%m%d-%H%M%S).sql
```

**Restore:**

```bash
cat corellia-<stamp>.sql | ssh user@host 'cd /opt/corellia && \
  docker compose -f compose.deploy.yaml exec -T postgres psql -U "$POSTGRES_USER" postgres'
```

Schema is idempotent (`CREATE TABLE IF NOT EXISTS`) so a restore onto a fresh
volume just works; the daemon re-projects all read-models from the log on boot.

A dump holds the GitHub App's keys and people's GitHub tokens (§10), sealed under
`CORELLIA_SECRET_KEY`. Keep that key somewhere other than beside the dump: apart,
neither gives anything away. A restore needs both, and without the key the console
refuses to start rather than run without its App.

**Backup (JSONL):** copy the mounted file, e.g.
`scp user@host:/opt/corellia/out/events.jsonl ./`.

### Worktrees

The engine creates worktrees under `.corellia/worktrees/` **inside the mounted
target repo** (`TARGET_REPO_PATH` → `/workspace`). Because the target repo is a
host bind-mount (§6), those worktrees live on the host and survive container
replacement automatically. Preserved-on-SIGTERM trees (ADR-026) are left on disk
there for inspection after a deploy.

## 6. How the target repo lands on a remote host

Locally you mount a checkout. On a remote host there is none, so **clone on the
host** into a named path and mount it:

```bash
ssh user@host 'git clone https://$GITHUB_TOKEN@github.com/<owner>/<target-repo>.git \
  /opt/corellia/target-repo'
```

Set `TARGET_REPO_PATH=/opt/corellia/target-repo` in the host `.env`;
`compose.deploy.yaml` mounts it at `/workspace`. `GITHUB_TOKEN` in the `.env`
authorizes the container's own clone/fetch/push against the same remote. The
clone persists on the host across redeploys (it is not in any Docker volume), so
its worktrees and history are durable.

## 7. Restart, upgrade & rollback

- **Crash restart** — `restart: unless-stopped` in compose brings the daemon back
  automatically; it re-projects state from the event log on boot, and still waits
  for an answer on every commission it had parked.
- **Upgrade** — `scripts/deploy.sh <new-tag>`: graceful SIGTERM drain → pull →
  recreate → verify (§3).
- **Rollback** — deploy a previous tag with the same drain-and-recreate flow:

  ```bash
  DEPLOY_HOST=user@host scripts/deploy.sh --rollback sha-<previous-short>
  ```

  Because tags are immutable and the event log is append-only and forward-
  compatible, rolling the image back does not roll back state — the older daemon
  reads the same log. (This is why you deploy pinned tags, not `latest`.)

## 8. Observability & health

- **Is it alive?** — `GET /status` (bearer-gated) is the source of truth and
  backs the compose healthcheck:

  ```bash
  ssh user@host 'cd /opt/corellia && set -a && . ./.env && set +a && \
    curl -s -o /dev/null -w "%{http_code}\n" \
    -H "authorization: Bearer $FRONT_DOOR_TOKEN" \
    "http://127.0.0.1:${HOST_PORT:-8080}/status"'
  # → 200
  ```

  `docker compose -f compose.deploy.yaml ps` reports the same check as `healthy`.

- **Is it waiting for me?** — `GET /status` lists each parked commission with its
  question and deadline. A commission that touches a sensitive path (`auth`,
  `migrations`, anything that looks like credentials) asks for a grant before it
  goes on. Answer within 24 hours, or it is refused:

  ```bash
  curl -X POST -H "authorization: Bearer $FRONT_DOOR_TOKEN" \
    -H 'content-type: application/json' \
    -d '{"answer": "grant", "by": "sam"}' \
    "http://127.0.0.1:${HOST_PORT:-8080}/intents/<id>/answer"
  ```

  `deny` ends the commission. A question that is not about authority takes any
  answer, and the work starts again with it.

- **What is it doing?** — daemon logs:

  ```bash
  ssh user@host 'cd /opt/corellia && docker compose -f compose.deploy.yaml logs -f daemon'
  ```

- **What did it decide?** — tail the event log (the append-only record of every
  run):

  ```bash
  # Postgres substrate:
  ssh user@host 'cd /opt/corellia && docker compose -f compose.deploy.yaml exec -T postgres \
    psql -U "$POSTGRES_USER" -c "SELECT at, goal_id, type FROM corellia_events ORDER BY id DESC LIMIT 20"'
  ```

- **Watch a run graphically (dev/self-host)** — the `observe` compose profile
  bundles a Jaeger all-in-one so a run renders as a trace waterfall with zero
  external backend. It is a profile, so default deploys stay two containers.

  ```bash
  CORELLIA_OTLP_ENDPOINT=http://jaeger:4318 docker compose --profile observe up
  # then open the trace UI:  http://localhost:16686
  ```

  The profile lives in `compose.yaml`, **not** in `compose.deploy.yaml`: a
  production host should not run an unauthenticated all-in-one UI. For a durable
  backend on a real host, set `CORELLIA_OTLP_ENDPOINT` (via `.env`) to Honeycomb,
  Grafana Tempo, or an OTel collector, or set `LANGSMITH_API_KEY` to send traces
  to LangSmith — see docs/observability.md.

- **Get pushed the moments that matter** — set `CORELLIA_NOTIFY_WEBHOOK` (via
  `.env`) to a webhook URL and the daemon POSTs a compact JSON payload when a tree
  blocks on a decision brief, parks, resumes, opens a PR, or reaches a terminal
  outcome (done/failed/partial), or when two memories contradict each other and
  a person has to decide — so an operator is not polling `GET /status`.
  Optional `CORELLIA_NOTIFY_HEADERS` (a JSON object) carries webhook auth. Payload
  schema and the curated event set are in docs/observability.md.

## 9. The fleet: control plane + queue workers (ADR-051)

The daemon above is the one-box shape: one process takes webhook commissions
and runs them. The **fleet** splits that: a **control plane** (the operator
console, its API, and live streams) and **N queue workers**, each running one
whole job at a time, all on the same Postgres. It rides the `fleet` compose
profile, so hosts that do not opt in are unchanged.

**Images.** CI publishes two images with the same tags (§1):

| Image | Built from | Runs |
|---|---|---|
| `ghcr.io/<owner>/corellia` | `Dockerfile` (`runtime`) | the daemon, and the workers (entrypoint `src/daemon/worker.ts`) |
| `ghcr.io/<owner>/corellia-console` | `console/Dockerfile` | the control plane, serving the console at `/` |

**Host `.env`** — everything from §4, plus:

- `CORELLIA_WORKER_REPOS` — the repo key(s) the workers serve, spelled as GitHub
  spells them (e.g. `acme/widgets`). Unset, a worker derives the GitHub slug
  from the mounted repo's `origin` remote. Without a GitHub App this is also what
  the console offers; with one, an org's repo must be enabled as well (§10).
- `CORELLIA_WORKERS` (default 2) — how many worker replicas.
- `CORELLIA_MANAGED_WORKERS` (default 0) — how many workers that keep clones of
  their own, below.
- `CONSOLE_HOST_PORT` (default 8090) — the loopback port the console is published
  on. §10 puts it on the web.
- `FRONT_DOOR_TOKEN` is the operator token for the console as well.
- `CORELLIA_PUBLIC_URL` — the address people open, for signing in with GitHub
  (§10). Without it and `CORELLIA_SECRET_KEY` the console admits the operator
  token only.
- `CORELLIA_SECRET_KEY` — opens the GitHub App key and the org model keys stored
  encrypted in Postgres. The control plane and every worker need the same value
  (`openssl rand -base64 32`). It is not in the database backup: without it a
  restored database's stored keys cannot be opened.
- `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` — the GitHub App, when it was not
  created in the console. Set both or neither; they win over the stored App.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID` — let orgs pay to
  use the host's model key (§11). All three or none. The compose files keep the two
  secrets from the daemon and the workers.

**What a job runs on** (ADR-053). A job that belongs to an org gets a GitHub
token for its own repo, minted when a worker claims it, and the org's model key;
an org without one may run on the host's `OPENROUTER_API_KEY` if a factory admin
allows it or the org pays for it (§11). An org with neither cannot commission, and is told who can fix that. A job that belongs to no org runs on the host's `OPENROUTER_API_KEY`
and `GITHUB_TOKEN`. When a credential is missing or refused the job ends
`blocked`, and the console shows the reason and who can fix it. Commission it
again after fixing it. When GitHub or the database is down instead, the job goes
back to the queue and is tried again after 30 seconds, then 2, 5, 15, 30, and 60
minutes; after that it is `blocked` too. Workers drop their secrets from the
environment they pass to child processes, but a target repo's scripts run as the
same user as the worker, so only serve orgs whose code you would run on this
host.

**Workers for any registered repo** (ADR-064). The workers above build in the one
repo mounted for them. A `managed-worker` has none: it takes jobs on the repos
registered in the console and clones each when a job first needs it, with that
job's own GitHub token. Set in `.env`:

- `CORELLIA_MANAGED_WORKERS` — how many. `CORELLIA_WORKERS=0` beside it runs only
  these, and then `TARGET_REPO_PATH` matters to the daemon alone.
- `CORELLIA_WORKER_ORGS` — required: the GitHub owners whose repos may share these
  workers, comma-separated. A repo's scripts can read the other clones on its
  worker, so list only owners who may see each other's code. `*` accepts it for
  every org in the registry. The worker does not start without a choice.
- `CORELLIA_MANAGED_REPOS` — only these repos, not all of those owners'.
- `CORELLIA_WORKSPACE_MAX_CLONES` (default 20), `CORELLIA_WORKSPACE_MIN_FREE_GB`
  (default 5) — before making a clone, the worker removes the ones unused for
  longest until both hold.

The clones are in the `corellia-workspaces` volume, one directory per repo and
one clone per job running on it at once: `repos/<owner>/<name>@<id>/<n>`, where
`<id>` is GitHub's id for the repo (`gh api repos/<owner>/<name> --jq .id`), followed by
`-<count>` if the repo was removed and enabled again. Each job starts from the default branch
as it is on GitHub, with dependencies installed by `npm ci` (or `npm install`
where there is no lockfile). Other package managers are not in the image: such a
repo's job runs without its dependencies, and the worker's log says so. A job that
revises a pull request starts from that pull request's branch instead, still with the
default branch's dependencies: a check that needs a package the pull request itself
adds cannot be run there.

A clone holding a worktree, or a commit that is not on GitHub, is never removed to
make room. Those are what parked, interrupted, and unfinished jobs leave. When they
take all the room, jobs that need a new clone wait and then block, with a message saying
so. Look at what is there and remove what nobody needs:

```bash
docker compose -f compose.deploy.yaml --profile fleet run --rm --no-deps \
  --entrypoint sh managed-worker -c 'ls -d /var/lib/corellia/repos/*/*/*/.corellia/worktrees/*'
```

A clone found damaged is made again. If it held worktrees it is first renamed to
`<n>.damaged-<time>`; those are not counted or removed, so delete them yourself.

When an admin removes a repo in the console, each worker deletes every clone it has
of it, unfinished work and damaged clones included: within about a minute, or once
the job it is on ends.

**Deploy / upgrade** — the same one command with `--fleet` (or
`DEPLOY_PROFILE=fleet`). It pins both images to the tag, pulls, recreates, and
verifies the daemon's `/status` and the control plane's `/api/health`:

```bash
DEPLOY_HOST=user@host scripts/deploy.sh --fleet sha-<short>
```

**Scale** without a redeploy (the queue hands each replica its own jobs):

```bash
ssh user@host 'cd /opt/corellia && CORELLIA_IMAGE=… CORELLIA_CONSOLE_IMAGE=… \
  docker compose -f compose.deploy.yaml --profile fleet up -d --scale worker=4 worker'
```

**Shutdown and upgrades** — a worker drains on SIGTERM like the daemon: it
preserves the tree it is running and records that job `interrupted` (the
console shows why); it does not hand a half-built tree to another worker.
Queued and parked jobs stay in Postgres across the recreate. A parked job
prefers the worker that parked it (its worktree is there), but only while that
worker is registered and checking in; a recreated worker comes back with a new
id (`<container hostname>-<pid>`), so after a deploy any worker serving the repo
resumes the answered job. On one host they share the target-repo mount, or the
volume of clones, so the worktree is still there. On another host it is not: the
job then starts again from the branch it began at with the answer, and its log says
that the files it had changed are out of reach. A worker stopped while it was
still preparing a job's clone gives the job back to the queue.

**Target repo** — every `worker` mounts the same host checkout at `/workspace`
(§6) and builds in its own worktree under `.corellia/worktrees/`. Workers and
the daemon run as uid 1001, so the checkout must be owned by (and writable
for) that uid — `sudo chown -R 1001:1001 /opt/corellia/target-repo` — or git
refuses to operate on it.

**Improvement loop (optional, ADR-056)** — a job that ends with blockers can
queue one improvement job on the factory's own repo, which ends in a PR there.
Set on every worker:

- `FACTORY_REPO_SLUG` — that repo, as `owner/repo`. Unset, the loop is off.
- `STANDING_BUDGET_JSON` + `STANDING_SPEND_CEILING_USD` — what improvement jobs
  may spend, published to the queue when a worker starts.
- `STANDING_PER_TREE_CEILING_USD`, `STANDING_PERIOD_DAYS` (optional) — a cap per
  job, and how often the allowance starts over.

Improvement jobs run on a worker that serves the factory's repo: one with a
checkout of it, or a `managed-worker` once the repo is registered. A fleet whose workers all serve another repo queues them and never runs
them. They wait while product work is queued or running on that repo.

**Is it alive?** — `curl -s http://127.0.0.1:${CONSOLE_HOST_PORT:-8090}/api/health`
on the host (unauthenticated, backs the compose healthcheck); the console's
Fleet panel lists each worker, what it is running, and when it last checked in.

**Locally** the same shape builds from source:
`docker compose --profile fleet up -d postgres control-plane worker`
(see [`container.md`](container.md)).

## 10. The console on the web: reverse proxy and GitHub sign-in (ADR-052)

`compose.deploy.yaml` publishes the console and the daemon on `127.0.0.1` only.
Nothing is reachable from outside until a proxy on the host sends traffic in,
and that proxy is where TLS ends. To look at the console without one, use an SSH
tunnel: `ssh -L 8090:127.0.0.1:8090 user@host`, then <http://localhost:8090>.

### Behind the host's existing reverse proxy

This is the expected shape: the host already runs a proxy for its other sites,
and the factory brings none of its own. Point a DNS record at the host and add a
site to the proxy. For Caddy, in the host's Caddyfile:

```caddyfile
corellia.example.com {
	reverse_proxy 127.0.0.1:8090
}
```

Caddy obtains the certificate, and passes live event streams through unbuffered
as it stands. Another proxy needs both arranged: TLS, and response buffering off
for `/api/stream` and `/api/jobs/*/stream` (`proxy_buffering off` in nginx).

If Caddy itself runs in a container, its `127.0.0.1` is not the host's. Give that
container the host's network, or put it on a Docker network shared with the
control plane and proxy to `control-plane:8090`.

The daemon's webhook (`POST /intents`) needs a site of its own only if something
off the host commissions through it: the same block, with port 8080.

Then tell the console its address in the host `.env`, and redeploy:

```bash
CORELLIA_PUBLIC_URL=https://corellia.example.com   # the origin only, no path
CORELLIA_SECRET_KEY=…                              # openssl rand -base64 32
```

`CORELLIA_PUBLIC_URL` decides where GitHub sends people back to, which pages may
change things, and that cookies are HTTPS-only. Set it on every deploy. Without
it the console works its address out from the request, and believes
`X-Forwarded-*` only from a proxy that connects over loopback. In a container
the proxy's connections arrive from Docker's bridge address instead, so there
those headers are ignored.

A host with no proxy yet needs one; installing Caddy with the block above is
enough. The factory does not bundle one.

### Create the GitHub App and become the admin

1. Open the console and present `FRONT_DOOR_TOKEN`.
2. Under **Connect GitHub**, press **Create GitHub App**. Name an organization to
   own it, or leave that blank for your own account; an organization's App
   outlasts any one person. GitHub shows what the App may do. Confirm.
3. GitHub returns you to sign in. That sign-in, from that browser, makes your
   account a **factory admin**, who sees and may do everything the operator token
   can. The browser then forgets the token.

No key is copied by hand. The App's secrets are stored sealed under
`CORELLIA_SECRET_KEY`. Losing that key means deleting the `corellia_github_app`
row and creating the App again.

Only someone holding the operator token can do step 2, so it does not matter who
finds the address first. To make another account an admin, or yours if step 3 was
interrupted, present the token again and press **Sign in as factory admin**.

**Bringing your own App** instead: set `GITHUB_APP_ID`, `GITHUB_APP_SLUG`,
`GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, and
optionally `GITHUB_APP_WEBHOOK_SECRET`. Give the App these addresses under your
origin: callback `/api/auth/callback`, setup `/api/github/setup`, webhook
`/api/github/webhook`. Permissions: Contents and Pull requests read/write; Actions,
Checks, Commit statuses, Issues, Metadata, and organization Members read. Subscribe to
the Organization, Repository, Push, Check suite, Status, Issues, Issue comment, Pull
request, Pull request review, and Pull request review comment events, and leave user
token expiry on.

**An App created before these were asked for** keeps what it had. Add what is missing in
the App's settings on GitHub. Each account that installed it is then asked to approve the
new permissions. Everything else works until it does:

| Missing | Until then |
|---|---|
| permission Issues | issues labelled for the factory are not seen |
| permission Actions | a failed GitHub Actions job is fixed from its summary and annotations, without its log. Nor can the factory tell which branch a job ran for, so on its pull requests every one counts, also from a fork that has the same commit, and a name passes only when all of that name do |
| permission Commit statuses | CI that reports statuses instead of checks is not seen on pull requests |
| events | the same things are found by looking, within ten minutes |

### Grant access to repos

**Grant access** in the console leads to the App's install page. Whoever controls
an account picks its repos there. From then on GitHub decides who sees what:
people who can read a repo see its jobs, and people who can push to it may
commission, answer, and cancel, once two more things are settled. Someone who was
given a repo without belonging to its org can do that too, and sees nothing of what the
org spends.

**A model key.** On the org's page, under **Orgs**, an admin of the org saves its OpenRouter
key, or a factory admin lets the org use the host's, or the org pays to use it (§11). The
organization or account that owns the App may use the host's from the start; no other org
can until you allow it, and none can by default when the App came from `GITHUB_APP_*`.

**An enabled repo** ([ADR-054](adrs/ADR-054-repo-registry-and-managed-clones.md)).
Installing the App only makes a repo reachable. An admin of both the repo and its org
enables it on the org's page, and may then set its default branch, what one job may spend,
and the scripts and captures jobs may run, on the repo's own page. Those scripts run on your
workers, so think of an org's repo admins as people who can run code on this host. A
commission waits in the queue until a worker serves the repo (§9): one pinned to it with
`CORELLIA_WORKER_REPOS`, or a `managed-worker`.

A script can do the same with the operator token; every route is in `/api/openapi.json`:

```bash
api() { curl -sS -H "Authorization: Bearer $FRONT_DOOR_TOKEN" -H 'content-type: application/json' "$@"; }
api $URL/api/orgs                                                             # find the org's id
api -X PUT $URL/api/orgs/<id>/house-key -d '{"allowed":true}'                 # let it use the host's key
api -X POST $URL/api/repos -d '{"repo":"acme/widgets"}'                       # enable a repo
api -X PATCH $URL/api/repos/acme/widgets -d '{"declaredScripts":{"test":"npm-script:test"}}'
```

**Stopping work on a repo.** **Disable** on the repo's page stops new jobs and keeps
everything. **Remove** also deletes its settings, ends its waiting jobs, and has the workers
delete their clones with any work in them that was not pushed. It is refused while a job runs
on the repo. Past jobs and what they spent stay on record. A script sends
`-X DELETE $URL/api/repos/acme/widgets`.

A repo that is renamed on GitHub keeps its jobs and settings. When another repo takes over
a name, the waiting jobs of the one that had it end, and say why. A repo the App loses access to,
even for a while, stops taking jobs until an admin enables it again.

When someone loses access on GitHub, they lose it here: at once when GitHub's
webhook reaches the console, otherwise within 5 minutes for changing anything and
about an hour for looking. Webhooks are optional, so a host GitHub cannot reach
still works. Enabled repos are checked against GitHub every ten minutes there.

Jobs commissioned with the operator token on a repo no installation covers
belong to no org, and only factory admins see them.

### Work the factory proposes

The control plane watches enabled repos and files **proposals**: findings of
finished jobs, failing checks on the default branch, open issues labelled
`corellia`, and refreshes of the factory's repo knowledge after merges
([ADR-055](adrs/ADR-055-listener-channels-and-triage.md)). GitHub's webhooks make
this prompt; without them each repo is looked at every ten minutes. A proposal
starts nothing until someone who can push to the repo accepts it, under **Proposals** in
the console. They may first change the title, description, constraints, scope, intent,
budget, and spend ceiling. Rejecting takes a reason, and the same evidence does not return
for 30 days.

The job runs as one commissioned on that repo would: the repo must be enabled, its org
needs a model key, and the repo's scripts and ceiling apply. A script that decides through
the API sends back the `revision` it read, and is refused if the proposal has changed since.

Two settings on the control plane, both optional:

- `CORELLIA_ISSUE_LABEL` names another label.
- `CORELLIA_AUTO_REFRESH_REPOS=owner/name,…` lets those repos' merges refresh the
  factory's knowledge without a person. This spends model budget: at most one job
  per repo per hour, with a ceiling of one dollar for each kind of knowledge.

### Pull requests the factory follows

A pull request one of the factory's jobs opened is watched until it is merged or closed
([ADR-066](adrs/ADR-066-seeing-a-pull-request-through.md)). A failing check, a reviewer's
comment, or a conflict with the base branch queues a **revision**: a job that works on the
pull request's own branch and answers each comment. A conflict is resolved by merging the base
branch into the pull request, unless a file in conflict is binary or outside what the job was
commissioned to change: then a person has to. The factory never merges a pull request, approves,
closes, or resolves a thread.

Only people who can push to the repo are heard, asked of GitHub at each look. They can write
on a line, in a review, or in the conversation in a comment that starts with `/corellia`.
`/corellia stop`, anywhere on the pull request, has the factory leave it alone, and
`/corellia resume` has it go on. A revision that has not started when it is told to stop is
withdrawn, and one that is running stops before it pushes or answers. When the factory can go
no further it says so in one comment, and the console has the details: what a job died of or
what is left to spend is not written on GitHub.

A draft is worked on like any other, and never called ready. A check that has run for six
hours is left to a person.

The console's **Pull requests** page has them all, first those that need a person: ready to
merge, or stuck and why. On the page of the job that opened one, anyone who can write to the
repo can have the factory leave it alone, or go on with more dollars: each time at most what
the repo allows one job, and within the org's caps, both their own and those of whoever the
first job was for.

**What it costs.** Every revision is paid from what the first job left of its spend ceiling
($15 for a job that named none), counts against the org's caps, and runs on the repo's
settings as they are then. There are at most ten for a pull request, and three in a row in
which no person has said anything new, until somebody says to resume. Revisions of what an
improvement job opened are improvement work too, and draw on its envelope.

**What it asks of GitHub.** One look at an open pull request takes about five requests when its
checks pass and nobody has written, and about ten with a conversation, a few reviewers, and a
failing check. Each is looked at every ten minutes, and when something happens on it, at most
four times a minute. GitHub allows an installation at least 5,000 requests an hour, which
serves about 80 open pull requests that are busy, or 150 that are not. When it turns requests
down, the console asks nothing more about that installation's repos until GitHub says it may,
and no pull request changes where it stands meanwhile.

It is on for every enabled repo, and for the pull requests that were open before the control
plane could do this: comment `/corellia stop` on those it should leave alone before you
update. To turn it off for a repo, clear **Follow the pull requests it opens here** on its page, or:

```bash
api -X PATCH $URL/api/repos/acme/widgets -d '{"followPullRequests":false}'
```

How each pull request ends, merged, closed, or reverted within 14 days, is recorded either
way. A commit counts as a revert only if it touches a file the pull request changed. One that
was closed and is opened again is noticed within ten minutes for 14 days, and after that only
by webhook. One that the factory can no longer read, or whose branch was renamed, is shown as
stuck. A pull request that the single-process daemon opened is not followed.

## 11. Spend caps and billing (ADR-063)

### Caps

Caps need no setup beyond §10. They are dollars per calendar month in UTC, set on the org's
page under **Spend**; a cap of 0 stops all spend. An org's admins cap what all its jobs spend
and what one person's jobs spend. A factory admin caps the org's use of the host's key, at
cost.

A job that does not fit waits with the reason `spend-cap`, and one that never could is
refused when it is commissioned. A running job holds its whole dollar ceiling until it
stops, so lower ceilings let more jobs run side by side under one cap.

### Billing orgs through Stripe

Off until you set it up. Then an org with no model key of its own, and no free use of the
host's, can add a payment method and run on `OPENROUTER_API_KEY`. It is charged what
OpenRouter reports each job cost, plus your markup.

1. **Create the meter and its price.** One unit is one millionth of a dollar, so the price
   must be exactly this one; the console refuses any other. Use a test-mode key first.

   ```bash
   stripe_api() { curl -sS -u "$STRIPE_SECRET_KEY:" "$@"; }
   stripe_api https://api.stripe.com/v1/billing/meters -d display_name="Model spend" \
     -d event_name=corellia_model_spend -d "default_aggregation[formula]=sum"      # note the mtr_… id
   stripe_api https://api.stripe.com/v1/prices -d currency=usd -d unit_amount_decimal=0.0001 \
     -d "product_data[name]=Model spend" -d "recurring[interval]=month" \
     -d "recurring[usage_type]=metered" -d "recurring[meter]=mtr_…"                # note the price_… id
   ```

2. **Save the customer portal's settings** once in the Stripe Dashboard. Orgs change their
   card and find invoices there. Leave cancelling on if orgs may stop by themselves.
3. **Add a webhook endpoint** at `https://<your console>/api/billing/webhook` for
   `checkout.session.completed`, `customer.updated`, `customer.deleted`,
   `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, and
   `invoice.payment_failed`. Deliveries only make a change show sooner: the console also
   re-reads each account hourly.
4. **Set the three variables** in the host `.env` and redeploy with `--fleet`:

   ```bash
   STRIPE_SECRET_KEY=sk_…
   STRIPE_WEBHOOK_SECRET=whsec_…
   STRIPE_PRICE_ID=price_…
   ```

5. **Set your markup**, in percent, on the console's **Factory** page. Orgs cannot sign up
   before you do.

An org admin then sets a spend cap, which billing requires, and signs up under **Billing**
on the org's page. The same place shows whether the org can pay and what it has been charged
this month, and leads to its payment method and invoices.

An org keeps the markup it accepted until one of its admins accepts another there. To stop
an org that will not, cap its use of the factory's key at 0. Allowing an org the host's key
(§10) makes it free again.

Moving from test mode to live, or to another Stripe account, means new customers: delete the
rows of `corellia_org_billing` and of `corellia_usage_outbox` first, and have orgs sign up again.

### Usage Stripe has not confirmed

The **Factory** page shows usage still waiting to be sent, with the last error, and usage
that is **unconfirmed**: it was sent, no answer came, and four weeks passed, after which Stripe
may no longer recognise a repeat. It is not sent again by itself. Compare the customer's
usage in the Stripe Dashboard, then settle each row by hand:

```sql
UPDATE corellia_usage_outbox SET unconfirmed_at = NULL, reported_at = sent_at WHERE id = '…';  -- Stripe has it
UPDATE corellia_usage_outbox SET unconfirmed_at = NULL, sent_at = NULL WHERE id = '…';         -- it does not: send it
```

After restoring a database backup more than four weeks old, check the waiting rows the same
way before starting the console with the Stripe variables set.
