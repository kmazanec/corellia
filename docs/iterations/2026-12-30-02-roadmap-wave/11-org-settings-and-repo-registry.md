---
type: iteration
title: "28.11 — Org settings: model keys, the house-key grant, and the repo registry"
description: The control plane's settings slice, server and API only. Org admins save checked, sealed model keys; a factory admin grants the operator's; admins enable and configure repos, which follow GitHub's renames and revocations; and a commission is refused before it is queued when its repo or its key would stop it.
tags: [operator-console, control-plane, orgs, credentials, repo-registry, declared-scripts, security, adr-053, adr-054]
timestamp: 2026-12-30
status: landed; live proof pending
---

# 28.11 — Org settings and the repo registry

## Source

[org-model-api-keys](../../issues/org-model-api-keys.md), the console half, and
[repo-selection-and-on-demand-workers](../../issues/repo-selection-and-on-demand-workers.md),
slices (a) and (b). Managed clones and the console's screens are built separately.

## What landed

- **`console/server/src/settings/`**: `model-keys.ts` and `key-check.ts` (keys and the
  providers' word on them), `repo-registry.ts`, `repo-names.ts`, and `github-repos.ts` (rows,
  renames, and what GitHub says), and `stack.ts` (a warning for repos that are not Node).
- **Routes**, all typed for the web client: `/orgs/{orgId}/model-keys`,
  `/orgs/{orgId}/house-key`, `/repos/available`, `POST /repos`, and `/repos/{owner}/{name}`
  with `/disable` and `/sync`. `GET /repos` and the live stream now carry each repo's
  registration.
- **`commission-gate.ts`**: what a commission needs before it is queued.
- **In `src/`**: `readRepoSettings`, `modelKeyProblem` (one rule for the console and the
  worker), `orgKeyContext`, and `appendEvent`, which records an event inside a caller's
  transaction. New columns, all additive: a key's status and when it was checked; a repo's
  GitHub id, scripts, captures, and who configured it; and the App owner's account id.

## Decisions

[ADR-054](../../adrs/ADR-054-repo-registry-and-managed-clones.md) holds them. The ones most
worth questioning:

- Enabling takes an admin of the repo **and** its org; running it afterwards takes only the
  repo.
- A revoked repo stays revoked until an admin enables it again.
- Scripts are copied onto a job when it is commissioned, not read when it is claimed.

## Proof

- A key saved through the API is opened by the worker's own `PgCredentialProvider`.
- Eleven good, refused, malformed, and failing attempts to save a key, after which no
  response, header, log line, table row, or message holds the key, or its opening or closing
  part beyond the last four characters.
- For every settings route the API document lists: an outsider gets the same 404 as for
  something that does not exist, a member without the right gets 403, and a request from
  another site is refused and changes nothing. A test fails if a route is added without joining
  that list.
- Renames, traded names, a name taken over by a new repo, lost and regained access, a silent
  GitHub, webhooks, six people enabling one repo at once, and a repo edited here while GitHub
  is being read.
- Five protections were removed one at a time to see their test fail: the org match on a
  registered repo, the org half of enabling, the registry lock, the outage rule, and the key
  check at commission. The lock's first test passed without it, so it was rewritten to force
  the race.

## What remains

- A run against GitHub and OpenRouter themselves. The key check follows their published
  documentation and has only met fakes.
- The console's screens for all of this, and managed clones.
- Showing an org what its jobs spent, and recording the key's id on the job.
