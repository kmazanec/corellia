---
type: iteration
title: "28.03 — The improvement loop on the job queue"
description: One set of claim rules for both queues (job kind, repo registry, worker coverage, envelope, scope), improvement jobs minted from blocked jobs and charged once to a stored envelope, and an improve-factory path that can reach a PR.
tags: [improvement-loop, jobs, queue, worker, envelope, repo-registry, adr-027, adr-051, adr-056]
timestamp: 2026-12-30
status: complete
---

# 28.03 — The improvement loop on the job queue

Issue: [improvement-loop-on-the-queue](../../issues/improvement-loop-on-the-queue.md).
Design: [ADR-056](../../adrs/ADR-056-improvement-loop-on-the-queue.md).

## What landed

- **Claim rules** (`src/substrate/claim-rules.ts`): pure functions that both
  queues apply under their claim lock, and that `holds()` uses to say why a
  queued job is not claimable.
- **The envelope** (`src/substrate/standing-envelope.ts`, `pg-envelope.ts`):
  windows, reserve, and charging in the transaction that stops a job.
- **Minting** (`src/daemon/improvement-loop.ts`,
  `src/listener/improvement-commission.ts`, `run-evidence.ts`): one job per
  blocked job, carrying an extract of the failures its run logged.
- **A path that can finish**: `improve-factory` runs as itself, only decomposes,
  and ships through `implement` and `open-pr`.
- **The push gate** judges what a push adds to the remote. It had judged the
  whole history, which in this repo always contains a forbidden reference.
- **The single daemon** uses its envelope, and parked improvements start when
  the last product run ends.

## Decisions

- A parked product job does not hold improvement work up: it waits on a person.
- Improvement work targets the factory's own repo and no other. Without
  `FACTORY_REPO_SLUG` the loop is off, on workers and on the daemon.
- A job owned by an org that does not own the factory's repo mints nothing,
  because the commission quotes its run. Strict on purpose, and easy to relax.
- `improve-factory` gets no event-log tool. It decides in one call without tools,
  so the evidence travels in its spec.

## Proof

- `tests/substrate/job-queue-contract.ts` and `improvement-queue-contract.ts`
  run against the memory queue and Postgres. With the Postgres claim lock taken
  out, the racing tests fail.
- `tests/daemon/improvement-loop.test.ts`: worker loop, listener, and queue
  together, to an envelope that is spent.
- `tests/integration/improvement-job.test.ts`: the real engine and type library
  with a scripted model, from a blocked job to an opened PR.
- The worker entrypoint with the simulated engine on Postgres: a failed job
  queued an improvement job, which ran and was charged.

## What remains

- Repo-specific lessons reach the log, not project memory.
- No live run yet. It needs a worker that serves the factory's repo.
- An improvement resumed after a park in the single daemon is not charged for
  what it spends after the resume. Queue jobs are.
- `implement` refuses to write files that mention finding ids or build plans, so
  some of the factory's older sources are out of an improvement's reach.
