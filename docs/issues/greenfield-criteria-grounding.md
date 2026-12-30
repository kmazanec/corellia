---
type: issue
title: "author-acceptance-criteria cannot ground criteria for a greenfield/empty-scope deliverable and explores unboundedly"
description: For a goal whose scope is an empty directory (greenfield CLI), the criteria leaf reads the host repo 50-90+ steps searching for anchors that cannot exist yet, never emits, and runs out the tree deadline — six daemon proof runs, zero criteria frozen, while the implement leaf built and judge-passed the same deliverable in ~2 minutes. Criteria authoring needs a greenfield mode grounded in the spec, not the repo.
tags: [engine, acceptance-criteria, milestone-loop, greenfield, anchors, explore-economy, deliver-intent]
timestamp: 2026-09-23
status: fixed-pending-live-proof
kind: bug
severity: high
---

# author-acceptance-criteria cannot ground greenfield criteria and explores unboundedly

## Problem

ADR-032 acceptance criteria are verify-on-read: each criterion anchors to a
file, script, or capture. For a **greenfield** deliverable — a CLI to be created
in an empty scope directory — there is nothing to anchor to at authoring time.
The criteria leaf responds by surveying the HOST repo for grounding it can never
find: 50–92 read-class tool calls across 27–32 minutes, never emitting, until
the ADR-046 tree deadline kills it. Its null artifact then cascade-blocks
judge-acceptance and the PR leaf, and the milestone loop never gets a
done-condition (`0/0` criteria in every round).

The prompt-pressure mechanisms all fired and were insufficient: the make-goal
read-without-write nudge (once, at 12 reads, ignored for 78 more); the
`_explore-economy` skill's scope-anchoring guidance; and the new two-stage
read-without-emit steer never fires for this type at all — the type carries a
write grant, so it is not explore-then-emit shaped under ADR-039's key.

Meanwhile the IMPLEMENT leaf for the same goal builds the CLI and passes its
judge in ~2 minutes — the factory can do the work; it cannot freeze a greenfield
done-condition.

## Evidence

Daemon proof runs, 2026-07-07 (events under `out/corellia/events.jsonl`,
intents `proof-word-count-{1..6}`):

- Run 4 (deepseek pins): round-0 implement emitted a working `wc.mjs` and
  passed `critique-code`; the round-1 "Mint acceptance criteria" leaf ran 8.9
  min to the tree deadline. 0/7 → 0/0 criteria.
- Run 5b (defaults + 300s high-band timeout): criteria leaf made ~50 reads over
  32 min — reading `src/library/skills/*`, engine sources, docs — never emitted.
- Run 6 (with the read-without-emit steer landed): implement PASSED at 2.4 min;
  the criteria leaf made 92 reads over 27 min, never emitted. The steer did not
  apply (write grant → not explore-then-emit shaped).

Contrast: the live-tail commission (runs 18–22, a brownfield goal with a real
scope) minted 11 runnable criteria first-try — grounding existed, so authoring
converged. Related: [frozen-anchor-criteria-guess-identifiers](frozen-anchor-criteria-guess-identifiers.md)
is the same grounding disease at a later stage (criteria that DID emit but
guessed identifier anchors the implementation legitimately named differently).

## Proposed direction

(Rough, not committed.) A **greenfield mode** for criteria authoring, selected
mechanically when the goal's scope is empty/nonexistent at authoring time:

- Ground criteria in the SPEC, not the repo: behavioral criteria expressed as
  `{script}` / `{capture}` checks the factory will run against the deliverable
  once it exists (e.g. "node wc.mjs 'a b c' prints 3"), plus `{file}` existence
  anchors under the scope. No repo survey — the spec is the only ground truth a
  greenfield goal has.
- Possibly sequence criteria AFTER a walking-skeleton round (the anchors then
  exist), which is also the natural fix for the anchor-guessing issue — at the
  cost of a round-0 without a frozen done-condition (ADR-031/032 tension to
  resolve deliberately, not by patch).
- Widen the read-without-emit steer's trigger to any outputSchema leaf
  regardless of write grant, as a cheap backstop either way.

## Acceptance hint

A greenfield deliver-intent (empty scope dir) freezes runnable acceptance
criteria within a bounded number of reads (no host-repo survey), the milestone
loop assesses non-0/0 rounds, and the tree converges to a collected worktree /
PR — proven via a daemon commission like proof-word-count.

## Resolution

> **Fixed (2026-09-23, iteration 22; pending live proof).** Diagnosis found three
> compounding context defects rather than model stubbornness alone: the leaf
> (`kind: 'make'`, no write grant) was told to deliver FILES with write tools it
> did not have and nudged at 12 reads to "write the file(s) now"; it was never
> shown the tree's declared script/capture names, which `criteriaWellFormed`
> enforces but no file contains; and nothing told it the scope did not exist.
> The note above that the steer skipped this type for a write grant is not borne
> out — the type grants only `fs.read` + `retrieval.api`, so the steer applied
> but was outvoted. Fixed in the step loop: file-writing guidance, conventions,
> code-shape evidence, and the write nudge render only for leaves that deliver
> files; a new `GoalTypeDef.mintsAcceptanceChecks` flag threads the CHECK
> VOCABULARY into the criteria leaf's context; `groundScope`
> (`src/engine/leaf-grounding.ts`) classifies an absent/empty scope as greenfield,
> which adds a spec-is-your-ground-truth block and lowers the read-without-emit
> steer to 6/12 reads; the skill gives the greenfield rule (file checks for files
> the spec names, anchors only for spec-fixed literals). Sequencing criteria after
> a walking-skeleton round was deliberately not taken (it weakens the frozen
> round-0 done-condition). Detail:
> [iteration 22](../iterations/2026-09-23-00-greenfield-criteria-grounding/index.md).
> Follow-on: [daemon-declared-scripts](daemon-declared-scripts.md) — under the
> daemon only `{ file }` criteria are legal at all.

**2026-12-30.** Two live word-count runs froze runnable criteria for an empty directory
without one read, passed them, and were collected
([runs 3 and 5](../iterations/2026-12-30-02-roadmap-wave/00-milestone-loop-live-proof.md)).
They went through `commission:run`. The daemon, where this failed six times, is still to
be shown.
