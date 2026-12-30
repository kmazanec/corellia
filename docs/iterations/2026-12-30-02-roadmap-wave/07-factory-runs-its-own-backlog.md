---
type: iteration
title: "28.07 — The factory runs its own backlog and writes its own history"
description: An issue can be commissioned by name, a delivery records its own evidence and moves the issue it came from, the docs lint checks routing, catalogs, and the log, and GOAL-TYPES.md is checked against the registered types in demand bands.
tags: [self-hosting, issues, iterations, okf, lint, tiers, goal-types]
timestamp: 2026-12-30
status: fixed pending live proof
---

# 28.07 — The factory runs its own backlog and writes its own history

Issues: [factory-manages-issues](../../issues/factory-manages-issues.md),
[factory-authors-iterations](../../issues/factory-authors-iterations.md),
[factory-okf-discipline](../../issues/factory-okf-discipline.md),
[tier-band-semantics](../../issues/tier-band-semantics.md).

## What landed

- **Commission from an issue.** A slug goes in through `POST /intents`,
  `corellia commission <slug>`, or its `--queue`, and a whole commission comes
  out: criteria from the acceptance hint, the source issue, and a scope from the
  caller or the issue. Whatever the issue lacks is named in one refusal.
- **Records with evidence.** Delivery projects the run from the event log into
  its iteration record, cites the ADRs the work changed in the log, and moves the
  source issue.
- **A docs lint that covers the reserved files.** Where a finding belongs is a
  table the lint reads. Catalogs must match their directories, and the log must
  run newest first.
- **Bands, checked.** [ADR-061](../../adrs/ADR-061-tiers-are-bands.md) makes
  `low`, `mid`, and `high` the only tier words. The library lint compares every
  GOAL-TYPES.md row with the registered type and prints the row or cell to write.

## Decisions

- An issue may carry its own `scope`. With no person to interview, an unscoped
  commission would reach the whole repo, so it is refused
  ([ADR-034](../../adrs/ADR-034-issue-and-iteration-records-not-new-goal-types.md),
  amended).
- Routing is checked by structure only: a document that contradicts itself fails.
  Whether a finding deserved an ADR stays a judgment
  ([ADR-035](../../adrs/ADR-035-okf-conformance-and-routing-rules.md), amended).
- A log entry that points at nothing is a warning, so old history need not be
  rewritten to pass.

## What building it found

- The goal that opens the pull request pushes before delivery is recorded, so the
  iteration record and the issue's deletion never reached the PR. The branch is
  now pushed again after the record is committed; if that push fails, the run
  warns and the record stays in the local commit. It fails by design outside the
  factory's own repo (`FACTORY_REPO_SLUG`), where the clean-diff gate refuses
  `docs/iterations` content.
- A partial delivery deleted its source issue, losing the undelivered half. It now
  marks the issue `partially-fixed`.
- A scope written with a trailing slash did not count as overlapping the files
  below it, so two jobs could have edited one area at once.
- `improve-factory` escalated from high to high. The same band resolves to the
  same model, so the ladder is now one rung.
- DESIGN.md describes a terraced scan with cheap candidates and a winner deepened
  at full strength. The engine runs every candidate at the type's own band.
  DESIGN.md changes only by human decision, so this is left for the maintainer.

## Proof

Hermetic tests at each boundary, and one that runs from an issue file through
`commissionFromIssue` and delivery to a pushed branch without the issue. The docs
lint runs over what a delivery writes, whole and partial. `corellia commission`
was run by hand with `--print` and `--queue` against a local Postgres.

## What remains

- A live run commissioned from a real issue, which would prove the first three
  issues together.
- A way to commission an issue from the console.
