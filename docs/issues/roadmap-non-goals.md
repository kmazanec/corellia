---
type: issue
title: "Roadmap non-goals and deferred items"
description: The roadmap's out-of-scope and deferred list, preserved so the deferred items are not lost when ROADMAP.md is deleted.
tags: [roadmap, non-goals, deferred]
timestamp: 2026-06-25
status: open
kind: idea
severity: low
---

# Roadmap non-goals and deferred items

## Problem
`ROADMAP.md` (being deleted) carried a "Non-goals and deferred" section mirroring
PRD §4. The deferred items in particular are work that might one day be picked up;
they are captured here so deleting the roadmap does not lose them.

**Out of scope (non-goals):** team surfaces · hosted operation · dashboards ·
factory-factory · dangerous grants.

**Deferred (could resurface):** per-language adapters · signal-minted roots ·
semantic retrieval · full replay tooling.

**Where each stands (2026-12-30).** Built, and no longer deferred:

- Roots from outside signals: [listener-missing-channels](listener-missing-channels.md). They wait as proposals, and a person admits them.
- Semantic retrieval: [semantic-retrieval-vector-store](semantic-retrieval-vector-store.md).
- Replay: `corellia replay` for a whole run, and [judge-calibration-replay](judge-calibration-replay.md) for judges.
- Team surfaces, hosted operation, and dashboards, which ADR-050 brought into scope as the operator console.

Still out, on purpose: the factory building factories, and any grant to merge, approve,
deploy, or spend. The constitution lint refuses those grants.

Still deferred: per-language adapters. The export comparison,
the import graph, and the syntax check read only TypeScript or JavaScript, and a worker
installs npm projects only. Another language still runs its own declared scripts.

## Evidence
the roadmap (now folded into docs/iterations/index.md + docs/issues/) "Non-goals and deferred" section (mirrors PRD §4). Some deferred
items overlap with the ride-along items issue (semantic retrieval ≈ pgvector
retrieval; full replay tooling ≈ replay harness).

## Proposed direction
Treat the non-goals as deliberate boundaries (revisit only via a PRD/scope change).
Treat the deferred items as candidates that can graduate into a future iteration or
their own issue when motivated.

## Acceptance hint
A repo in a language other than TypeScript or JavaScript is commissioned, and its
adapter gives it the checks above. This issue then closes: the non-goals live in the
PRD and the constitution.
