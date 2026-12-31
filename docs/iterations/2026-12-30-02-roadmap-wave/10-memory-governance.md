---
type: iteration
title: "28.10 — Memory governance: lessons in, honest credit, conflicts settled, namespaces consolidated"
description: The memory slice of the roadmap wave — leaves state lessons and what they used, retrieval matches real titles, a contradiction check guards every write, and an operator can consolidate a namespace.
tags: [memory, lessons, governance, contradiction, consolidation, curate, adr-060]
timestamp: 2026-12-30
status: built, live proof pending
---

# 28.10 — Memory governance

Covers [lessons-never-produced](../../issues/lessons-never-produced.md) and
[memory-contradiction-and-consolidation](../../issues/memory-contradiction-and-consolidation.md).
The reasoning is in [ADR-060](../../adrs/ADR-060-memory-governance.md).

## What landed

- **Lessons in.** A leaf calls `report_memory` to state up to three lessons and
  name the memories it used (`src/engine/leaf-testimony.ts`).
- **Lessons found.** One term-overlap matcher (`src/memory/relevance.ts`) serves
  every store. Its scorer is a parameter.
- **Credit.** Only named memories are credited, and a blocked goal counts against
  them (`src/memory/credit.ts`).
- **Contradictions.** `src/memory/admission.ts` is the one way in: a screen, then
  `judge-contradiction` on suspicion, then policy. `corellia memory` shows and
  settles what waits on a person.
- **Consolidation.** `write_memory` and `retire_memory` are the tools
  `memory.write` grants. `corellia consolidate` runs the goal, and
  `namespaceStates` says what is due.
- **One database.** Under `DATABASE_URL`, type and global memory live in Postgres.

## Decisions

- A trusted memory is never displaced by a new claim. The first dissent is
  recorded, and a second from another tree goes to a person.
- Between two unproven claims the newer stands.
- The rules for a merge live in the tools, not the prompt.

## Proof

- `tests/memory/lesson-lifecycle.test.ts`: a lesson from one tree is injected into
  a related goal of the next, credited, and evicted after that kind of goal fails
  with it. An opposite lesson produces a conflict and one survivor.
- `tests/memory/consolidation.test.ts`: four memories, three of them
  near-duplicates, become two, with an eviction event for each that left.
- `tests/memory/admission.test.ts`: the policy table, a person's ruling, and a
  write that races another process.
- All three run in memory, on JSONL, and on Postgres. The brains are scripted; no
  model has been asked for a lesson yet.

## What remains

- **Live proof.** Whether a real model states lessons worth keeping, and how often
  the screen raises a false alarm.
- **A schedule.** The scheduler should call `consolidateStore` from a
  `maintenance` job.
- **Embeddings.** The matcher and the screen read words, not meaning.
- **Conflicts across layers** are not checked.
