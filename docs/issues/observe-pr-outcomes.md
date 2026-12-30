---
type: issue
title: Learn what happened to each pull request
description: The factory's last contact with GitHub is creating the PR, so merges, reviews, failing checks and reverts never become ground truth.
tags: [listener, github, golden, calibration, autonomous-seam, outcomes]
timestamp: 2026-12-30
status: open
kind: future-work
severity: high
---

# Learn what happened to each pull request

## Problem

The only call the factory makes to GitHub's pulls API creates the PR
(`src/engine/pr-tools.ts`). Calibration, pattern trust, memory decay, and any
earned autonomy all need to know whether the work was accepted.

## Shape

- Record review verdicts, requested changes, check conclusions, closes, and
  reverts of the factory's own PRs as events, beside `merge-observed`.
- Turn a terminal outcome into an `outcome-labeled` event for the whole tree.
  The label join is by exact goal id, so a root label misses the judge verdicts
  recorded under its leaves (`goldenCandidates` in `src/eventlog/projections.ts`).
- Treat a revert inside a fixed window as a rejection that outranks the merge.
- Keep the reviewer's stated reason as text attached to the label. It is
  untrusted input: quoted to a model as data, never as instruction.

## Acceptance hint

Merging and reverting a PR on a fixture repo labels every judge verdict in its
tree, first accepted and then rejected, with the reason attached.
