---
type: issue
title: "C2. No diff review surface before collection"
description: The operator must manually git diff and inspect every changed element before each merge; there is no structured review manifest.
tags: [scope-safety, collect, review]
timestamp: 2026-06-25
status: fixed-pending-live-proof
kind: idea
severity: medium
---

# C2. No diff review surface before collection

## Problem
There is no structured review surface before collection — the operator must
manually `git diff main..tree/<id>` and check every element by hand (that every
element id the JS depended on still existed, that no network call changed, etc.)
before each merge.

## Evidence
Operator did: manually `git diff main..tree/<id>`, checked every element id the JS
depended on still existed, that no network call changed, etc., before each merge.
Source: the gap-audit iteration (docs/iterations/2026-06-24-01-gap-audit-tiutni/index.md).

## Proposed direction
A `collect` step that produces a structured **review manifest** (files changed,
public-symbol/contract deltas, scope conformance, test delta) so the operator (or an
auto-gate) reviews intent, not raw diff lines.

## Acceptance hint
Collection emits a review manifest summarizing files changed, public-symbol/contract
deltas, scope conformance, and test delta — reviewable without reading raw diff
lines.

## Resolution

**2026-09-23 — partially-fixed.** Backlog audit (2026-09-23): a `files-touched` event lists each changed file as in- or out-of-scope (`src/engine/sandbox-finalization.ts`, rendered by `src/eventlog/render.ts`), and shell writes outside scope are logged `scope-escaped` (iteration 24). Remaining: public-symbol / contract deltas, the test delta, and a single manifest artifact.

**2026-12-30 — fixed-pending-live-proof.** Collection appends one `review-manifest`
event (`src/engine/review-manifest.ts`) with every changed file, its line counts and
whether it is in scope, exports added, removed, and changed, contract files changed, and
test cases added and removed. All of it is computed from git and source text. `open_pr`
appends the same manifest to the pull-request body (`src/engine/reviewable-pr.ts`), with
removed exports, removed or skipped test cases, and out-of-scope files first. Every list
is bounded and says how many entries it left out.

Known limits: exports are compared only for TypeScript and JavaScript, and test cases
are counted only for those, Python, and Go. The manifest names the files it could not
analyse. A change to a class member or a constant's value is not reported as a signature
change. A test case moved to another file counts as one removed and one added.

Two live runs (5 and 8 of [28.00](../iterations/2026-12-30-02-roadmap-wave/00-milestone-loop-live-proof.md))
recorded the event at collection. Remaining: a live run whose pull request carries it.
