---
type: iteration
title: "28.16 — The structure flywheel: a split that delivered is shown to the next goal of its shape"
description: The flywheel slice of the roadmap wave — goal shapes hold no words, a memo holds only goal types and their order, splits count once their tree has ended, hints and lenses reach the prompt, and a person sees what is ready to sign.
tags: [flywheel, split-memo, pattern-trust, terraced-scan, decide, adr-011]
timestamp: 2026-12-30
status: built, live proof pending
---

# 28.16 — The structure flywheel

Covers [structure-flywheel-barely-turns](../../issues/structure-flywheel-barely-turns.md).
The reasoning is in the 2026-12-30 amendment to
[ADR-011](../../adrs/ADR-011-flywheel-trust-mechanics.md).

## What landed

- **A shape without words.** `src/flywheel/shape.ts` reads type, intent, empty repo,
  scope breadth and kind, and the kinds of value in the spec.
- **A memo without text.** `src/flywheel/pattern-key.ts` writes a goal shape and a split
  as one key that reads back into steps. A store refuses anything else.
- **Counting at the end.** Splits are noted during the tree and settled by
  `src/flywheel/settle-splits.ts` after the root's own gates.
- **Offering.** `src/flywheel/standing.ts` picks the split for a goal: only one that has
  delivered more trees than it failed, signed before unsigned, then the better record.
- **The prompt.** `src/brains/split-guidance.ts` adds the pattern and the scan lens. A
  context with neither gives the same prompt as before.
- **Signing.** `corellia patterns` starts with what is ready to sign, its record, and the
  command that signs it.

## Decisions

- One pattern store serves repos of different owners. Goal types and their order may
  cross; titles, paths and requirements may not. So a signed split can no longer be
  replayed verbatim: the brain fills in its steps, and is asked once more if it departs.
- A signed split that starts failing is set aside with its signature. Only a person
  changes a status.
- Memos under the old key are kept, listed apart, and never offered or signed.

## Proof

- `tests/flywheel/learning.test.ts`: the engine, a shared store and the real prompts, with
  only the network stubbed. Two differently worded jobs share a pattern, the second is
  shown the first's split and none of its words, a failed tree's split leaves the prompt
  untouched, and a signed split is followed.
- `tests/flywheel/shape.test.ts`: fourteen kinds of job from the fixtures, the commissions
  and the suite, and the shape of each.
- `tests/substrate/pattern-store-contract.ts`: one suite for the in-memory store, a new
  Postgres table, and a table that still has the decision column.

## For the proposal queue

`patternsReadyToSign(await patterns.list())` in `src/flywheel/standing.ts` is pure and
returns the key, steps and record of each candidate. A person's yes goes through
`promotePatternTrust` in `src/engine/pattern-trust.ts`, which refuses a split that has not
earned it.

## What remains

- **Live proof.** Two live commissions of one shape, where the second log shows
  `pattern-consulted` with the first's split.
- **No scan runs in production.** `design-arch` is the only type that declares one. It
  holds file tools, so it takes the step loop, which makes a single candidate. The lens
  works wherever a scan runs; making one run there is a separate piece of work.
- **`propose-pattern` has no tool** to write a memo with. The engine records provisional
  memos itself, so nothing waits on it.
- **Trust is factory-wide.** Per-project pins are not built.
