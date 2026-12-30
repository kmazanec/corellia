---
type: adr
title: "ADR-062: a guessed anchor may move once, on evidence; the claim never moves"
description: Acceptance criteria are frozen before the code exists, so a file anchor can name something the implementation never promised. Two mechanisms fix that. An author-time check rejects an anchor found in neither the spec nor the worktree. During the milestone loop, a stale anchor may move to the export that replaced it, at most once per criterion, when git, a test, and the round's scripts support it and the acceptance judge passes the round. The claim and the file never change. Amends ADR-032.
tags: [adr, acceptance-criteria, milestone-loop, anchors, done-condition, deterministic-gate]
timestamp: 2026-12-30T12:00:00-05:00
---

# ADR-062: a guessed anchor may move once, on evidence; the claim never moves

**Status:** Accepted (built; live proof pending) · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** no
**Supersedes:** none · **Superseded by:** none · **Amends:** ADR-032 (decision 1, the frozen target)
**Relates to:** ADR-031 (the milestone loop)

## Context

ADR-032 freezes the acceptance criteria at round 0, before any code exists. That keeps
the target from drifting. A `{ script }` criterion ages well under the freeze. A
`{ file, anchor }` criterion may not: its anchor is often a guess at what the code will
call something. A correct implementation that picks another name fails the criterion in
every round. One run ended at 9 of 11 criteria with no blocked goals, stopped only by two
such anchors
([issue](../issues/frozen-anchor-criteria-guess-identifiers.md)).

A criterion has two parts. The **claim** is the requirement. The **probe** (`check`) is
how the loop tests it. Only the probe can be wrong in this way.

## Decision

**1. The author may not guess.** `author-acceptance-criteria` gains the deterministic
check `anchorsGrounded`. It rejects an anchor that appears in neither the spec nor the
worktree. The spec is the author's own plus the commission the tree started from. The
refusal names each anchor and three ways to repair it: use a string the spec states, drop
the anchor and assert only that the file exists, or use a `{ script }` criterion.

**2. A stale anchor may move once.** After a round's checks run, the engine looks at each
unmet criterion that has an anchor. It proposes a new anchor only when every rule below
holds. The proposal goes to `judge-acceptance` with its evidence. If the judge passes the
round, the engine appends a `criterion-amended` event, re-runs the moved probe, and uses
it in later rounds. If the judge refuses, nothing changes and the criterion stays unmet.

**3. The amendment is visible.** The event carries the old anchor, the new anchor, and
the evidence with file and line. The collect commit lists every amended criterion, so
whoever merges the work sees that a check moved.

## What stops this from weakening a criterion

The risk is a loop that passes by editing its own test. These rules prevent that. No
model chooses the new anchor or whether to propose one.

| Rule | What it prevents |
|---|---|
| The claim and the file never change. | Lowering the requirement itself. |
| An anchor that the commission or the claim states never moves. | Renaming something the operator asked for by name. |
| Only a plain code identifier moves. Flags, phrases, and output text do not. | Rewording user-visible behavior. |
| An anchor the file had at the base never moves. | Hiding a regression: the tree deleted something that was there. |
| An anchor the tree exports from another file never moves. | Excusing code in the wrong place. |
| The new anchor must be an export this tree added, and absent from the file at the base. | A probe that was already true before the work. |
| A test file this tree touched, with at least one case that runs, must use the new export. A mention in a comment, a string, or an import does not count. | An empty export added to satisfy the probe. |
| Every script and capture criterion must pass, and one of the scripts must be a test script. | Moving a probe while the behavior is broken or unproven. |
| The new name must share a topic word with the claim or the old name, and be the only best match. | Picking an unrelated export, or choosing between two. |
| One move per criterion per run. | Following the code from round to round. |
| `judge-acceptance` must pass the round. | Accepting a name whose code does not meet the claim. |

If git or a source file cannot be read, there is no proposal. Every failure leaves the
criterion unmet, which is what happened before this decision.

## Alternatives considered

- **Let the decide step rewrite criteria between rounds.** The model that wants the round
  to pass would edit the definition of passing. ADR-032 exists to prevent that.
- **Drop anchors entirely.** A string the spec fixes, such as a command name or a flag, is
  a cheap and honest check. Only guessed names are the problem.
- **Drop a stale anchor and keep the bare file check.** This is simpler, but the criterion
  would then pass for any file at that path.
- **Rely on the author-time check alone.** It cannot catch a guess that happens to be a
  word the repo already contains. Both anchors in the run above are.

## Tradeoffs

- **The judge gains weight.** The rules show that a tested, related export exists. They
  cannot show that it satisfies the claim. That last step is the judge's, and ADR-031
  already requires its pass to ship.
- **Some stale anchors stay unmet.** Amendments work only for TypeScript and JavaScript
  exports, and only when a test uses the export by name. A default export, a class
  member, or another language gets no amendment. The run then delivers a partial, as it
  did before.
- **The topic-word rule is a heuristic.** It can refuse a valid rename with no word in
  common. Refusing is the safe direction.
- **"Appears in the worktree" is a weak form of grounding.** A common word passes. The
  check catches invented names and leaves the rest to the amendment.

## Consequences

- "Frozen" in ADR-032 now means that claims, files, scripts, and captures are frozen, and
  that an anchor may move under the rules above.
- `CheckContext` has an optional `commissionText`, for checks that ask what the spec says.
- Without a worktree, neither mechanism acts.
