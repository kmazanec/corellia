---
type: issue
title: Tune tiers and scans from traces
description: Default tiers, repair tiers, scan width, and model tags are constants; the log already holds the evidence to propose better ones.
tags: [engine, tiers, model-catalog, terraced-scan, calibration, improvement-loop]
timestamp: 2026-12-30
status: open
kind: idea
severity: medium
---

# Tune tiers and scans from traces

## Problem

Each type's default tier, the tier a repair runs at, and the scan width are
constants. `traceStats` and `toolCallSignal` measure how they perform and are
only displayed.

## Shape

- Compare first-attempt pass rate, repair count, and cost per accepted artifact
  by type and tier. Propose one change at a time as an improvement PR.
- Attach a golden replay at the old and the new setting. A cheaper tier that
  loses accuracy is rejected by the PR's own check.
- Judge on accepted outcomes, not on the factory's own verdicts: a lenient judge
  would otherwise look like a good model.

## Depends on

[observe-pr-outcomes](observe-pr-outcomes.md).

## Acceptance hint

A type with a high pass rate produces one PR lowering its tier, with the replay
result in the body, and a type with few labelled outcomes produces none.
