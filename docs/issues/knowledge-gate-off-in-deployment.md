---
type: issue
title: Plan with fresh repo knowledge in deployment
description: The coverage gate and persisted repo facts are enabled only in the example scripts; the daemon and the worker plan without them.
tags: [daemon, worker, knowledge, comprehend, coverage-gate]
timestamp: 2026-12-30
status: open
kind: bug
severity: high
---

# Plan with fresh repo knowledge in deployment

## Problem

`buildLiveEngine` takes `knowledge: true` to turn on the coverage gate. The
example scripts pass it. `src/daemon/engine-selection.ts`, which builds the
engine for both the daemon and the worker, does not. Deployed trees therefore
split a repo they have not mapped.

## Shape

- Turn it on for deployed engines, with a switch to turn it off.
- Measure one commission with and without it on a repo that has no artifacts:
  first-run cost and time, second-run cost and time, and criteria passed.
- Mapping a large repo is expensive once and cheap after, so the first run on a
  repo should say that it is mapping.

## Acceptance hint

A worker's second commission on an unchanged repo reuses the first one's
architecture map, and the recorded comparison justifies the default.
