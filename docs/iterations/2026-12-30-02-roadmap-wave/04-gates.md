---
type: iteration
title: "28.04 — Four deterministic gates: secret values, risk by path segment, review manifest, criterion anchors"
description: A shared secret-value scanner on every push and emission, risk patterns that match whole path words, a review manifest computed from git and source text, and acceptance-criterion anchors that cannot be guessed and may move once on evidence.
tags: [iteration, deterministic-gate, secrets, risk, review, acceptance-criteria, adr-062]
timestamp: 2026-12-30
status: landed; live proof pending
---

# 28.04 — Four deterministic gates

## Source

Issues [secret-value-diff-gate](../../issues/secret-value-diff-gate.md),
[collect-review-manifest](../../issues/collect-review-manifest.md),
[frozen-anchor-criteria-guess-identifiers](../../issues/frozen-anchor-criteria-guess-identifiers.md),
and the risk item in [ride-along-items](../../issues/ride-along-items.md).

## What landed

- **Secret values** (`src/library/secret-values.ts`, `secret-diff.ts`,
  `src/engine/secret-gate.ts`). One scanner checks build leaves, every push, tree
  emission, and knowledge artifacts. A refusal names file, line, and kind.
- **Risk** (`src/library/risk.ts`). Patterns match whole segments and words.
- **Review manifest** (`src/engine/review-manifest.ts`, `review-manifest-render.ts`,
  `reviewable-pr.ts`). It is an event at collection and a section in the PR body.
- **Criterion anchors** (`src/library/anchor-grounding.ts`,
  `src/engine/milestone/anchor-amendment.ts`).
  [ADR-062](../../adrs/ADR-062-criterion-anchor-amendment.md) has the rules.

## Decisions

- **The secret gate runs before the push, not only at emission.** A tree pushes its
  branch before the emission gate runs, and a pushed secret has already leaked.
- **No detector for bare high-entropy strings.** Lockfile hashes, git SHAs, UUIDs, and
  base64 images all look like secrets. The scanner needs a known token shape or a value
  assigned to a secret-like name. A random string with neither passes.
- **Fake values pass in diffs, but not in knowledge artifacts.** Tests need fake tokens.
  A knowledge note never does.
- **If git cannot produce the diff, the secret gate refuses.** A manifest that cannot be
  built does not block: it is a summary, and the PR body says that it is missing.
- **Risk defaults grew.** Whole-word matching would have lost `oauth`, `authorization`,
  and `keystore`, so they are now patterns of their own.
- **Exports are read by a small scanner, not a parser.** `src/` has no runtime
  dependencies except `pg`.

## Proof

- Secret scanner over this repo's 788 tracked files: no hits. Over 9,247 system files: 12
  hits, mostly documentation samples.
- Export scanner against the TypeScript compiler: the same names for all 1,130 exports in
  520 repo files. In 4,844 dependency files (27,018 exports), 2 files differ.
- Test-case counter: 2,492 cases in this repo, the same as a grep count.
- Ten of the amendment rules were removed one at a time. Each removal failed the test
  written for that rule.
- An engine run in a real worktree converges on a guessed anchor and names the change in
  its collect commit (`tests/engine/anchor-amendment.test.ts`).

## What remains

- A live run for each gate. The three issues name the proof they need.
- Exports are compared only for TypeScript and JavaScript, and anchors move only there.
- Password values made of dictionary words are not caught.
