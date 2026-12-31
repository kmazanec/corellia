---
type: issue
title: Keep a maintenance schedule
description: Consolidation, pattern proposals, knowledge refresh, and golden replay have goal types or tools and nothing that starts them.
tags: [listener, jobs, scheduler, consolidation, calibration, knowledge-refresh]
timestamp: 2026-12-30
status: open
kind: future-work
severity: medium
---

# Keep a maintenance schedule

## Problem

`consolidate-memory`, `propose-pattern`, and `corellia calibrate` exist. Nothing
starts them. The queue has a `maintenance` job kind that no one enqueues.

## Shape

- Start upkeep on evidence rather than on a clock where possible: consolidate
  after enough new memories, replay a judge's golden set after its rubric or
  model changes, refresh a region after merges drift it.
- Upkeep runs inside the standing envelope, below product and improvement work.
- Each run records why it started, so a schedule that finds nothing can be
  slowed or dropped.

## Acceptance hint

An idle factory with twenty new memories consolidates once, records the reason,
and stays idle after that; a queued commission always goes first.
