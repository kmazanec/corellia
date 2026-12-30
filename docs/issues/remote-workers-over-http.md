---
type: issue
title: Run workers on other machines without giving them the database
description: Every worker needs the Postgres address, which holds every org's jobs and sealed keys; a worker on someone else's machine needs an HTTP link and a token of its own.
tags: [worker, control-plane, jobs, credentials, security, adr-051]
timestamp: 2026-12-30
status: open
kind: future-work
severity: low
---

# Run workers on other machines without giving them the database

## Problem

A worker claims jobs, writes events, and settles spend through a direct Postgres
connection. That is right for a fleet on one host. A worker elsewhere, such as an
org's own machine that keeps its code in-house, would need the address and
password of the database that holds every org's jobs. ADR-051 plans an HTTP link
as its third phase, and nothing tracked it.

## Shape

- An HTTP implementation of `WorkerLink` (`src/contract/jobs.ts`), passing the
  contract suite the Postgres and memory queues pass.
- A token per worker, issued in the console, limited to one org's repos, and
  revocable. The control plane resolves each job's credentials (ADR-053), so the
  worker never sees the key that seals them.
- Events and spend go through the same link, and the control plane checks that
  they belong to a job this worker holds.
- A parked job needs its worktree: push the branch at park, or resume only where
  it parked.

## Acceptance hint

A worker with only the console's address and its token claims a job for its org,
runs it, and opens the PR. It cannot see or claim another org's job, and revoking
its token ends its claims.
