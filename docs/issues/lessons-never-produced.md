---
type: issue
title: Produce lessons, and find them again
description: Every report the engine builds carries an empty lesson list, so memory is never written; and a stored lesson matches only a goal whose whole title it contains.
tags: [engine, memory, lessons, retrieval]
timestamp: 2026-12-30
status: open
kind: bug
severity: high
---

# Produce lessons, and find them again

## Problem

The spawner-mediated memory design has a store, promotion by parents, causal
decay, and layers. It has no input: `buildReport` and its siblings in
`src/engine/reports.ts` set `lessons: []`. Retrieval would miss anyway:
`projectMemory` returns a memory only when its text contains the entire query,
and the query is the child's title.

## Shape

- Let a leaf state at most a few lessons when it emits. A lesson is one claim
  with the evidence for it, and none is the normal answer.
- Match by term overlap, or by the embedding index when it is present.
- Promotion passes the contradiction check and an eval before a lesson is
  injected anywhere, and the first lessons are provisional.
- Credit a memory only when the goal says it used it. Crediting every injected
  memory on success teaches the store nothing.

## Acceptance hint

A lesson from one tree is injected into a related goal of the next, is named in
that goal's report, and decays when the goal it advised fails.
