---
type: issue
title: Plan with fresh repo knowledge in deployment
description: Deployed engines map a repo before they plan and reuse the map on later jobs; whether that pays for itself has not been measured.
tags: [daemon, worker, knowledge, comprehend, coverage-gate]
timestamp: 2026-12-30
status: partially-fixed
kind: bug
severity: high
---

# Plan with fresh repo knowledge in deployment

## Problem

`buildLiveEngine` takes `knowledge: true` to turn on the coverage gate. The
example scripts pass it. `src/daemon/engine-selection.ts`, which builds the
engine for both the daemon and the worker, does not. Deployed trees therefore
split a repo they have not mapped.

## Shape

- Turn it on for deployed engines, with a switch to turn it off.
- Measure one commission with and without it on a repo that has no artifacts:
  first-run cost and time, second-run cost and time, and criteria passed.
- Mapping a large repo is expensive once and cheap after, so the first run on a
  repo should say that it is mapping.

## Acceptance hint

A worker's second commission on an unchanged repo reuses the first one's
architecture map, and the recorded comparison justifies the default.

## Resolution

**2026-12-30 — partially-fixed** ([ADR-065](../adrs/ADR-065-knowledge-follows-the-repo.md)).

Landed: the daemon and the workers run with the coverage gate, and
`CORELLIA_KNOWLEDGE=off` turns it off. What a job learns is filed under the repo's
name at the commit it read, so later jobs reuse it from another clone or another
worker. Learning is held to a third of a job's money and time, and the log says when
a job is mapping. `tests/daemon/worker-knowledge.test.ts` proves the reuse through the
real queue worker with a scripted model.

Remaining: the measured comparison. Run it on a checkout of this repo:

```bash
export OPENROUTER_API_KEY=sk-or-...
npm run live:knowledge -- logs-since
```

It makes four runs of a small feature and spends at most $20. Record the table it
prints here or in an iteration. If the runs with the gate do not pass more criteria, or
cost less by the second run, turn the default off in `learnsRepoFirst`
(`src/daemon/config.ts`).

The comparison covers region dives, which are what a job with a scope pulls in. A job
with no scope at all may pull in whole-repo maps, about fifty cents each. To measure
those too, commission one with `scope: []`.
