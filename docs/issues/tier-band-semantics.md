---
type: issue
title: Reconcile tier semantics — low/mid/high capability bands vs GOAL-TYPES' haiku/sonnet/opus
description: The code resolves tiers as capability bands over an 11-model OpenRouter catalog while GOAL-TYPES.md still specifies literal haiku/sonnet/opus; one of them should be declared authoritative in an ADR.
tags: [brain, model-catalog, tiers, docs, adr-needed]
timestamp: 2026-07-07
status: fixed-pending-live-proof
kind: idea
severity: low
---

# Reconcile tier semantics — low/mid/high capability bands vs GOAL-TYPES' haiku/sonnet/opus

## Problem
GOAL-TYPES.md's tier map assigns literal model names (haiku/sonnet/opus) per
type; the engine implements tiers as `low/mid/high` capability bands resolved to
the cheapest satisfying model in an 11-model OpenRouter catalog, filtered by
needs (vision/context/tool-calling). The band design is arguably better — it
survives model churn and prices per call — but the divergence means the library
doc no longer describes the running system (e.g. map-repo runs mid, not haiku),
and future tier decisions have no single source of truth.

## Evidence
- capability-scout sweep (2026-07-07): "tiers are named low/mid/high (capability
  bands → cheapest-satisfying OpenRouter model), NOT literally haiku/sonnet/opus;
  the GOAL-TYPES.md tier map is not literally wired."
- GOAL-TYPES.md "Tier map" section.

## Proposed direction
A short ADR blessing the band abstraction as the authoritative semantics (the
likely call: bands are what ADR-era model churn demands; the haiku/sonnet/opus
table was always a proxy for "nothing to decide / determined / weighs
alternatives"), then amend GOAL-TYPES.md's tier map to speak in bands with the
assignment rule unchanged. The alternative — wiring literal model names — should
be recorded as considered and rejected (or chosen, if the operator disagrees).

## Acceptance hint
An accepted ADR names the authoritative tier semantics; GOAL-TYPES.md's tier map
matches the code's actual resolution behavior; no dangling references to literal
model-name tiers remain in the library docs.

## Resolution

**2026-09-23 — partially-fixed.** Backlog audit (2026-09-23): ADR-044 keeps `Tier` as an abstract capability band resolved by `src/brains/model-catalog.ts`. Remaining: an explicit decision that bands are authoritative over model names, and GOAL-TYPES.md still speaks in haiku/sonnet/opus.

**2026-12-30 — fixed-pending-live-proof.** ADR-061 makes demand bands the only tier vocabulary. GOAL-TYPES.md states every type's exact grants, ladder, and leaf rule in bands, and `npm run lint` compares each row with the registered types (`src/library/goal-type-doc.ts`), naming the row or cell to write. Seven types disagreed on tier, leaf rule, or being listed at all; ADR-061 says which side was right. Grants were summaries and are now exact. A ladder must now climb. No model name is used as a tier in the library docs, the README, or the PRD. Nothing here needs a live run except `improve-factory`'s shorter ladder.
