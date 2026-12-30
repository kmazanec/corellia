---
type: adr
title: "ADR-011: Split-memo matching by spec-shape signature; trusted walks verbatim; only humans trust"
description: The structure flywheel matches splits by a deterministic specShape signature, and only a human may promote a memo to trusted. Amended 2026-12-30 — the signature holds no words, a memo holds only goal types and their order, a trusted memo is a structure the brain fills in rather than a decision replayed verbatim, and a split counts only once its tree has ended.
tags: [adr, flywheel, split-memo, spec-shape, trust]
timestamp: 2026-12-30T12:00:00-05:00
---

# ADR-011: Split-memo matching by spec-shape signature; trusted walks verbatim; only humans trust

**Status:** Accepted · **Date:** 2026-06-10 (decided iteration 2; recorded retroactively) · **Stretch:** no · **Contract:** yes
**Supersedes:** none · **Superseded by:** none · **Amended:** 2026-12-30 (below: the key, what a memo holds, what trust does, when a split counts)

## Context

The structure flywheel (DESIGN.md "Memoized splits") needed implementation
choices: how a node recognizes "this goal matches a known split shape," what
consulting a memo means at each trust level, and who may promote.

## Options considered

- Deterministic `specShape` signature (normalized structural fingerprint of
  the typed spec) as the match key — chosen.
- LLM-judged similarity matching — rejected for v1: nondeterministic matching
  makes "replays bind the same shape" impossible to guarantee.
- Allowing the engine to promote a memo to trusted after N clean walks —
  rejected: trusting structure is the design's canonical authority-gap act;
  no outcome statistic underwrites it.

## Decision

Splits are memoized under a `specShape` signature. Consultation by trust
level: a **trusted** memo is walked verbatim — derivation skipped, but the
split eval still runs (judgment is never skipped); a **provisional** memo
arrives as a `patternHint` in `BrainContext` — a suggestion the fresh
derivation weighs. Promotion to trusted exists only as
`PatternStore.promote(shape, 'trusted')`, called solely by the human ceremony
— no engine code path invokes it. Recurrence detection (autonomous →
provisional) and demotion-by-decision complete the lifecycle.

## Rationale

Deterministic matching is what makes memoized splits *reproducible* — the
flywheel's entire value over re-derivation. Keeping judgment unskipped on
trusted walks is the safety net for the known signature-collision risk.

## Tradeoffs & risks

- `specShape` collisions could walk a wrong trusted memo; the split eval is
  the designed safety net. Named sharp edge.
- The promotion ceremony has no surface yet (CLI vs PR-style review —
  open question, ride-along).

## Consequences for the build

- **Source of truth:** `src/contract/pattern.ts` (SplitMemo/PatternStore,
  frozen), `src/flywheel/shape.ts` (signature), consultation in
  `src/engine/engine.ts`, stores in `src/substrate/`.
- Any future promotion surface calls the existing API; it must record the
  signoff as an event (`signed_off_by` provenance).

## Amendment (2026-12-30) — a memo is a structure, and only a finished tree speaks for it

**Why.** Three facts broke the decision above in use
([issue](../issues/structure-flywheel-barely-turns.md)). The signature included words
from the title, so two descriptions of one job rarely matched. A memo stored the first
goal's whole decision, whether or not its tree worked. And one store now serves every
worker, while the repos belong to different owners: replaying a stored decision verbatim
would hand one owner's titles, paths and requirements to another owner's job.

What stays: matching is deterministic, the split eval always runs, and only a person
promotes to trusted.

**1. The goal shape has no words in it.** `specShape` reads the goal type, the intent,
whether the repo is still empty, how wide the scope is and which kinds of file it covers,
and what kinds of value the spec holds. Example: `deliver-intent:production:area-code:list+text`.
Every part comes from a fixed vocabulary. It is coarse: a fix and a feature in one
directory look alike. That is acceptable because an unsigned pattern is only evidence.

**2. A memo holds goal types, their order, and counts.** Its key is the whole pattern,
`<goal shape> => <steps>`:

    deliver-intent:production:area-code:list+text => author-acceptance-criteria, implement+(1), open-pr(2)

`+` means several side by side, and `(1)` means "after step 1". A store refuses to record
anything that does not read back as such a key, so no title, path or requirement can enter
it. This is what a pattern may carry from one repo to another, and all it may carry.

**3. Each split of a shape has its own record.** A better split takes over by having the
better record. The other keeps its counts, and a signature covers exactly the split the
person saw. A split is offered only while it has delivered more trees than it has failed.
A signed split that falls below that line is set aside, keeps its signature, and is marked
in `corellia patterns`. The machine never changes a status.

**4. A split counts when its tree has ended.** Success needs both the split's own part and
the whole tree to deliver, the root's gates included. A failed part counts against it. A
split whose part was fine in a tree that failed elsewhere counts neither way. Nor does a
failure while the tree waits for a person. One tree counts once per pattern.

**5. Trusted means "follow this structure", not "replay this decision".** The brain is
shown the signed steps and writes every child for the goal at hand. A split that departs
from them is sent back once, and what comes back stands and is judged. A signature governs
how a goal is split, not whether. The cost is one brain call per matching split, which a
verbatim replay saved. What remains is the reproducible part: the same shape of goal gets
the same shape of tree.

**Memos under the old key** stay in the table and the log. No goal matches them, no brain
sees them, and they cannot be signed. `corellia patterns` lists them apart. Their counts
are not carried over, because an old memo counted every split of its shape together. The `decision` column of an
existing Postgres table is neither read nor written, and a new table does not have it.

**Alternatives rejected.** *Keep the decision and strip its text on read*: the text would
still sit in a shared table, one bug away from a prompt. *One store per owner*: every
owner would start from nothing, and structure without words is what can be shared.
*Match on similarity of meaning*: rejected above, for the same reason.

**Risks.** A coarse shape can group jobs that should split differently; the record then
stays mixed and the pattern stops being offered. Trust is factory-wide: the per-project
pins that DESIGN.md describes are not built.

**Source of truth:** `src/flywheel/` (`shape.ts`, `pattern-key.ts`, `standing.ts`,
`settle-splits.ts`), `src/engine/decision/pattern-offer.ts`, `src/brains/split-guidance.ts`,
and the shared store contract in `tests/substrate/pattern-store-contract.ts`.
