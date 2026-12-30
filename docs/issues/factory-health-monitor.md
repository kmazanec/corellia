---
type: issue
title: Notice when the factory itself is sick
description: Each tree fails safely on its own, but nothing looks across trees, so a broken provider or prompt fails every commission in turn.
tags: [listener, observability, circuit-breaker, improvement-loop, autonomy]
timestamp: 2026-12-30
status: open
kind: idea
severity: medium
---

# Notice when the factory itself is sick

## Problem

Spend ceilings, deadlines, and no-progress halts protect one tree. Ten trees
failing in the same way cost ten ceilings before a person reads the log.

## Shape

- Group recent failures by signature across trees: provider errors, one judge
  rejecting everything, one type never converging, one repo's checks always red.
- When a signature passes a threshold, stop claiming the work it affects and
  leave the rest running. Record what stopped, why, and what would restart it.
- File one improvement goal with the grouped evidence in place of the retries.
- Restart on a cheap probe, or on a person's word.

## Acceptance hint

With a provider returning errors, the third failing job stops the queue with one
clear notice, and recovery restarts it without a person.
