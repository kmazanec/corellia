---
type: issue
title: Propose the next work, ranked
description: The issue backlog and the tree findings are inert; the factory should propose what to do next, with reasons, for a person to approve.
tags: [listener, admission, triage, issues, prioritization]
timestamp: 2026-12-30
status: open
kind: future-work
severity: medium
---

# Propose the next work, ranked

## Problem

`parseIssueToCommissionSeed` can turn an issue into a commission and has no
caller. The queue is oldest-first, so nothing expresses that one piece of work
matters more than another.

## Shape

- Read open issues, findings, signals, and recent outcomes, and file a short
  list of proposals through the triage queue that ADR-055 introduces.
- Each proposal cites its source and states what it unblocks, an estimated cost
  from past trees of that shape, and how it would be checked.
- Rank by what a person can verify: dependents, repeated findings, severity. Do
  not ask a model for a value score.
- A rejection is remembered with its reason, and the same evidence cannot
  propose the same work again.
- A cap on open proposals keeps the person's attention from being the cost.

## Acceptance hint

Against this repo's own backlog the factory files at most five proposals, each
citing an issue, and a rejected one does not return unless its evidence changes.
