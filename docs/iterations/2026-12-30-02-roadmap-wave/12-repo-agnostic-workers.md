---
type: iteration
title: "28.12 — Repo-agnostic workers: a clone per job, and nothing carried between repos"
description: The worker half of repo selection — managed clones under a workspace root, the shared stores narrowed to one repo or org per job, outages that put a job off instead of blocking it, and SIGTERM preserving the tree in the job's own clone.
tags: [worker, control-plane, repo-selection, git, workspace, security, tenancy, memory]
timestamp: 2026-12-30
status: landed (live proof pending)
---

# 28.12 — Repo-agnostic workers

Decision: [ADR-064](../../adrs/ADR-064-repo-agnostic-workers.md). The registry and
commissioning half of the
[issue](../../issues/repo-selection-and-on-demand-workers.md) is a separate slice.

## What landed

| Piece | Where |
|---|---|
| Clones: slots, locks, making, checking, evicting, installing | `src/workspace/` |
| Pinned or managed, and whose repos | `src/daemon/worker-config.ts` |
| Everything narrowed to one job, and undone after it | `src/daemon/job-runs.ts` |
| Narrowed stores | `PgEventStore.scopeReads`, `src/substrate/repo-pattern-store.ts`, `src/workspace/org-memory.ts` |
| Outage or refusal, and trying again later | `src/credentials/outage.ts`, `src/substrate/deferral.ts`, `WorkerLink.defer` |
| What a resumed job lost | `src/daemon/parked-work.ts` |
| Passing git a token, for fetch and push alike | `src/engine/git-askpass.ts` |
| Compose service `managed-worker`, and the image | `compose*.yaml`, `Dockerfile` |

## Settled while building

- An answered job whose worker died after claiming it lost the operator's answer.
  The claim now keeps it until the job finishes.
- Git stopped part-way by a shutdown looks like a damaged clone. It is told apart,
  or a shutdown would have deleted good clones.
- `esbuild` holds the worker's environment for as long as `tsx` runs. Making only
  `node` unreadable would have left the same secrets readable there.
- The image had no CA certificates, so git could not have cloned over HTTPS.
- When the database was what had gone down, putting a job off failed too, and the
  idle worker's heartbeats would have kept the job `running` for good. The worker
  now holds a job's outcome until the queue has it.
- A database restart ended the worker process: nothing listened for the error a
  pool raises when an idle connection drops. Every pool is now opened by
  `src/substrate/pg-pool.ts`, which does.
- A job handed back at shutdown could have started anyway if its clone finished
  just then. The worker checks before it runs.

## Proof

- `tests/daemon/managed-worker.test.ts`: a worker clones a repo it has never seen
  from a git server that accepts only the job's token, and opens a PR from a job
  branch against a default branch named `trunk`. No secret is in the log, the job,
  the transcripts, the worker's output, or any file under the root.
- The same suite runs jobs of two orgs through one worker on Postgres. A lesson
  reaches the model again on its own repo and on no other org's. Removing either
  narrowing makes it fail.
- `tests/daemon/worker-shutdown.test.ts` sends SIGTERM to the real worker process,
  during a job and during a clone, and cuts its database connections.
- `tests/workspace/`: escapes, crash leftovers, damage, a wrong origin, planted
  git settings, two workers on one root, and what eviction never removes.
- The queue contract suite covers `defer` on memory and Postgres.
- Reading a worker's environment as the same user was measured here, on a copy of
  `node`: mode 0755 gave up the secret, 0711 refused.

## What remains

- A live run: the App's token, a real repo, a real install.
- The image was not built: no Docker daemon here. The compose files were checked
  with `docker compose config`.
- A user or container per job (ADR-064, "What is still exposed").
- Package managers other than npm, and setup beyond an install.
