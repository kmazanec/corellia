---
type: issue
title: Earn autonomy by track record
description: What a goal type may do without asking is fixed; it could widen per repo on measured outcomes and one signature, and narrow by itself.
tags: [constitution, risk, authority, human-gate, calibration, autonomy]
timestamp: 2026-12-30
status: open
kind: idea
severity: medium
---

# Earn autonomy by track record

## Problem

The design lets autonomy be earned and says nothing about how. Risk thresholds
and gates are the same on the first day and after a hundred accepted PRs.

## Shape

- Keep a record per repo, goal type, and risk class: delivered, accepted,
  reverted, and corrected in review.
- When a record passes a threshold, propose one named widening, such as "routine
  dependency updates in this repo skip triage". A person signs it once.
- Narrow automatically on a revert or an escaped defect, with no signature.
- The constitution bounds what can be offered. Merging, spending past a ceiling,
  and self-approval are never on the list.

## Depends on

[observe-pr-outcomes](observe-pr-outcomes.md) and
[escalations-deny-themselves](escalations-deny-themselves.md).

## Acceptance hint

A signed widening takes effect only for its repo and type, and one revert
removes it.
