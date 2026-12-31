---
type: issue
title: Resume interrupted work
description: Stopping a worker ends its job for good although the worktree and the event log are preserved; a deploy needs a person to recommission.
tags: [worker, jobs, worktree, salvage, deploy]
timestamp: 2026-12-30
status: open
kind: future-work
severity: medium
---

# Resume interrupted work

## Problem

A worker that receives SIGTERM records its job `interrupted`, which is terminal
(`src/contract/jobs.ts`). The worktree and the log survive, and nothing uses
them. A crashed worker's job is requeued but starts from an empty attempt.

## Shape

- Requeue an interrupted job when the shutdown was the factory's own doing.
- Start the new attempt from the last attempt's branch when that branch holds
  round commits, and hand the milestone loop its recorded rounds so that it
  assesses before it plans.
- Carry the spend already recorded into the ceiling, so resuming cannot double
  a budget.
- Uncommitted work is salvage to look at, never trusted as done.

## Acceptance hint

Killing a worker after round one and starting another delivers the intent, with
round one's commits kept and one ceiling over both attempts.
