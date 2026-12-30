---
type: issue
title: Turn the structure flywheel
description: Provisional patterns and scan lenses never reach the model, the first recorded split is frozen even if it failed, and matching depends on title words.
tags: [engine, flywheel, split-memo, terraced-scan, brain]
timestamp: 2026-12-30
status: open
kind: bug
severity: medium
---

# Turn the structure flywheel

## Problem

- `patternHint` is set in `src/engine/decision/context.ts` and read by no brain,
  so a provisional pattern changes nothing.
- A scan's `lens` is recorded in the event and never reaches the prompt, so k
  candidates are k draws of the same prompt.
- `recordDecision` keeps the first split for a shape, whether or not the tree it
  shaped succeeded. A person signing trust may be signing a failed decision.
- The shape key includes words from the title (`src/flywheel/shape.ts`), so two
  descriptions of the same job rarely match.
- The CLI's `promotionCandidates` has no caller, so nobody is told a pattern is
  ready to sign.

## Shape

Give the hint and the lens a line in the decide prompt. Record a pattern only
when its tree delivered, and replace a stored decision with a better one. Key on
type, scope shape, and the kinds of children rather than words. List promotion
candidates with their record where proposals are triaged.

## Acceptance hint

Two differently worded commissions of one shape share a pattern; the second is
shown the first's split; and a pattern whose tree failed is never offered.
