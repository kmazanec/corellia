---
type: issue
title: Give each job its own sandbox on a shared worker
description: Every job on a worker runs its repo's scripts as the same user, so one org's code can read and change another's clone; a factory open to strangers needs a user or a container per job.
tags: [worker, security, tenancy, isolation, deploy, adr-064]
timestamp: 2026-12-30
status: open
kind: future-work
severity: high
---

# Give each job its own sandbox on a shared worker

## Problem

A worker runs a repo's install and test scripts as its own user. ADR-064 lists
what that code can do: read and change every other clone in the workspace, leave
a process running after its job, take the next job's token while git uses it, and
stop the worker. `CORELLIA_WORKER_ORGS` limits who shares a worker, so today the
operator must trust every org on it. That holds for one company. It does not hold
for a console any GitHub account can sign in to.

## Evidence

- [ADR-064](../adrs/ADR-064-repo-agnostic-workers.md), "What is still exposed".
- The worker review in this wave confirmed that a process a script leaves behind
  outlives the job's time limit.

## Shape

- The worker keeps the engine, the model keys, and the GitHub token. Only the
  repo's own commands leave it.
- `process-runner.ts` and `workspace/command.ts` are the two places that start a
  repo's code. A sandbox behind them covers scripts, captures, and installs.
- Smallest version: one container per job, with that job's clone mounted, no
  network after install, and limits on memory, processes, and time.
- The container's end is the end of everything the job started.

Decide first whether the worker may start containers on its host, which hands it
the host, or asks a separate runner to.

## Acceptance hint

Two jobs from different orgs run at once on one worker. A script in the first
cannot list, read, or change the second's clone, cannot see its processes, and
leaves nothing running when its job ends. `CORELLIA_WORKER_ORGS=*` is then safe,
and ADR-064's list is empty.
