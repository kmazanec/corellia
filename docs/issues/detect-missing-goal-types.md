---
type: issue
title: Notice a missing kind of work
description: When goals keep blocking because no type fits, the pattern shows the library lacks a type, and nothing looks for it.
tags: [library, goal-types, improvement-loop, refusals]
timestamp: 2026-12-30
status: open
kind: idea
severity: low
---

# Notice a missing kind of work

## Problem

A goal that fits no type is forced into the nearest one, and fails for reasons
that read like model error. The decide prompt is given type names without
descriptions, so the brain cannot say that none fits. Several types are also
unreachable: no code mints `propose-pattern`, `improve-factory`, or
`consolidate-memory`, and no other type's guidance names them.

## Shape

- Give the split prompt a line of purpose per type, and a way to answer that
  nothing fits.
- Cluster those answers with tool refusals and scope escapes. A cluster that
  recurs across repos becomes an improvement goal proposing a type: its input
  contract, evals, grants, tier, and skill section.
- Report types that no tree has used, which are candidates for removal.

## Acceptance hint

Five goals that need one unsupported kind of work produce one PR proposing a
type for it, and the constitution lint passes on that PR.
