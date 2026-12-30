---
type: issue
title: Charge a tree only for what it broke
description: A declared script that already fails on the base commit becomes a criterion the tree cannot meet, and the loop spends its budget trying.
tags: [engine, acceptance-criteria, milestone-loop, declared-scripts]
timestamp: 2026-12-30
status: open
kind: bug
severity: medium
---

# Charge a tree only for what it broke

## Problem

In a live run the `test` and `typecheck` criteria were red before the tree
wrote a line, because the checkout lacked a workspace's dependencies. The
milestone loop re-planned around failures it had not caused, then blocked.

## Shape

- Run each declared script that a criterion names once on the base commit,
  before the first round, and record the result.
- When a script is red at the base, compare failures rather than exit codes
  where the runner reports them; otherwise mark the criterion as unprovable and
  tell the person who commissioned it.
- When repairing the script is the point of the commission, the red baseline is
  the expected starting state and stays a criterion.

## Acceptance hint

On a repo whose `test` script is already red, an unrelated commission delivers
with a note naming the standing failure, and a commission to fix that script
still has to turn it green.
