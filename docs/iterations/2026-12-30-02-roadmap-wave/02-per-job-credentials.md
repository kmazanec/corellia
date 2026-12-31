---
type: iteration
title: "28.02 — Per-job credentials: each job on its org's keys and its repo's token"
description: The worker half of org model keys and of the GitHub App's per-job tokens — credentials resolved at claim, bound to one engine per job, and kept out of everything that can be read back.
tags: [credentials, security, tenancy, worker, brain, github-app, orgs]
timestamp: 2026-12-30
status: landed (live proof pending)
---

# 28.02 — Per-job credentials

Decision: [ADR-053](../../adrs/ADR-053-per-job-credentials.md).

## What landed

| Piece | Where |
|---|---|
| Resolving a job's credentials from Postgres | `src/credentials/pg-credential-provider.ts`, over `sealed-store.ts`, `model-key.ts`, `repo-tokens.ts` |
| Handing them over with the claim | `src/credentials/credentialed-link.ts`, a decorator over any `WorkerLink` |
| A token that is replaced near expiry and stops when access does | `src/credentials/job-git-token.ts` |
| Keys only from an injected map | `src/brains/llm.ts` (`env`), `src/brains/model-env.ts` |
| Noticing that a provider refused an org's key | `src/brains/keyed-fetch.ts` |
| PR tools on a token source | `src/engine/git-token.ts`, `src/engine/pr-tools.ts` |
| One engine, bound to each job in turn | `src/daemon/job-engine.ts`, `Engine.bindJob` |
| Secrets out of the worker's own environment | `src/daemon/host-secrets.ts` |

## Settled while building

- `JobOutcome` gained `blocked`, so a job stopped by its credentials is not
  counted as failed work.
- A refusal the queue did not take is kept and recorded before the next claim.
  Otherwise the worker's idle heartbeats would hold the job's lease forever.
- A worker with no model key now starts and blocks each job with the reason,
  where it used to run an engine that failed each one.
- With `CORELLIA_ENGINE=simulated` no credentials are resolved: nothing is spent
  or pushed.
- The listener forgets a brief raised by a run that then threw. It would
  otherwise have parked the next run of the same job on it.
- `branch-pushed` recorded the remote URL as configured, and the deploy runbook's
  clone command puts a token in that URL. The event and tool output now drop it.

## Proof

- `tests/daemon/job-credentials.test.ts` runs whole jobs through the real loop,
  listener, engine, tools, and child processes, against a scripted model and a
  local bare repo. It checks which key and token were used, and that no secret is
  in the event log, the job record, the transcript, a child's environment, the
  worker's environment, or its log.
- `tests/engine/push-branch-job-credential.test.ts` has real `git` answer an
  HTTP 401 with the token, and shows that hooks and credential helpers do not run.
- `tests/credentials/` covers the key order and refusals on a real Postgres.
- A real worker process on Postgres blocked an org job and an unowned job, each
  with its reason. No model or GitHub call was made.

## What remains

- A live run: a real App token pushing to a real repo, and a real org key.
- The console half of
  [org-model-api-keys](../../issues/org-model-api-keys.md).
- One job per OS user or container, before the factory serves code its operator
  would not run on the host (ADR-053, "What this does not protect against").
