---
type: issue
title: Replay a run whose region dive found nothing
description: The event for proceeding without a dive's facts depends on what is on disk, which a replay does not have, so such a run reads as diverged when nothing changed.
tags: [replay, comprehension, observability, knowledge]
timestamp: 2026-12-30
status: open
kind: bug
severity: low
---

# Replay a run whose region dive found nothing

## Problem

When a dive produces no facts, the build that waited on it starts from a map of the
region made by scanning its files, and `dependency-degraded` records that
(`injectStructuralFloor` in `src/engine/dive-floor-handoff.ts`). The event is appended
only if the scan finds something. A replay runs without the repo (`src/replay/replay-run.ts`),
so its scan finds nothing, the event is missing, and the run is reported as diverged.

## Evidence

- Seen while writing the tests for a revision that merges its base branch (ADR-066). The cause
  was found by reading. No test holds it yet.

## Shape

- Record the degraded dependency whether or not the scan finds anything, and say in its text
  which it was. The event is then a fact about the dive alone.
- A log recorded before that still has to replay: where it has no event, the comparison lets
  one more pass.

## Acceptance hint

A recorded run whose dive found nothing replays as reproduced, from a directory that does not
hold the repo.
