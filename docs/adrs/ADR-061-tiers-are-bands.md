---
type: adr
title: "ADR-061: tiers are demand bands, and GOAL-TYPES.md is checked against the types"
description: The code has treated a tier as an abstract band (low, mid, high) since ADR-044, while GOAL-TYPES.md assigned each type a vendor's model names, so nothing said which was authoritative and the two drifted. Bands are authoritative. Low means nothing to decide, mid means the specification determines the answer, high means alternatives must be weighed; the catalog places models in bands by capability and serves a demand with the cheapest that fits, upward only. A ladder strictly climbs and ends at a human. GOAL-TYPES.md states every type's exact grants, ladder, and leaf rule, and the lint fails, naming the row or cell to write, when it disagrees with the registered types.
tags: [adr, tier, model-catalog, goal-types, constitution, lint, docs]
timestamp: 2026-12-30
---

# ADR-061: tiers are demand bands, and GOAL-TYPES.md is checked against the types

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** no (`Tier` is unchanged)
**Relates to:** ADR-005 (per-tier provider routing), ADR-027 (improve-factory
harness), ADR-029 (comprehension recurses), ADR-031 (the ship-gate judge),
ADR-034/035 (docs the factory keeps), ADR-044 (the model catalog)

## Context

ADR-044 made `Tier` an abstract band that a catalog resolves to a model per call.
`GOAL-TYPES.md`, the library's specification, still assigned each type one
vendor's model names. Two sources of truth, and no check between them, had
drifted further than vocabulary:

| Type | The document said | The code said | Right |
|---|---|---|---|
| `map-repo` | lowest tier in one table, middle in another; a leaf | mid → high; may split | code (live runs re-tiered it; ADR-029) |
| `deep-dive-region` | a leaf | may split | code (ADR-029) |
| `implement` | may split | a leaf | code (its parent splits a build too large for one leaf) |
| `judge-acceptance` | middle → top | high | code (it is the last check of the run; a wrong pass ships) |
| `promote-memory` | middle → top | mid | code (when in doubt it should reject, not climb) |
| `improve-factory` | top → human | high → high | **document** (see decision 3) |
| `open-pr` | absent | registered | code |

Grants were summaries in the document ("retrieval API", "drive browser"), so
nobody could compare them, and several described tools the type does not hold.

## Decision

**1. Bands are the only tier vocabulary.** A type's `tier`, an event's tier, and
every library document say `low`, `mid`, or `high`. A model name never appears as
a tier. What picks the band is the work:

| Band | Demand | Catalog capability |
|---|---|---|
| low | nothing to decide; a deterministic check verifies the output in full | 1–3 |
| mid | specified well enough that the answer is determined | 4–6 |
| high | alternatives must be weighed | 7–10 |

Specification quality, not stakes, picks the band.

**2. The catalog alone turns a band into a model.** A demand is served by the
cheapest model in the band that meets the call's needs (image input, context
size, tool-calling reliability), or by the next band up when the band has none.
It is never served from below; when nothing fits, resolution fails with an error.
An operator's pin for a band wins when it meets the needs. Changing models is a
catalog edit and touches no type.

**3. A ladder climbs.** It starts at the type's default band, every rung is a
higher band than the one before, and after the last rung the goal blocks to a
human. The constitution lint enforces this. `improve-factory` declared high
twice, meant as "ask a stronger model". The same band resolves to the same model,
so it bought a second attempt at the same question; the ladder is now one rung,
and its skill sends real doubt to an `investigate` child or to the recoverable
route.

**4. GOAL-TYPES.md is exact where it can be, and checked.** One table per kind,
one row per type, with the exact grants, the ladder in bands, and `leaf_only`.
`npm run lint` compares each row with the registered type
(`src/library/goal-type-doc.ts`). A type with no row gets the row to paste; a
wrong cell gets the cell to write. Other columns are prose and are not checked.

## Options considered

### A. Bands are authoritative; the document is checked against the code — chosen
Bands survive model churn, price each call by what it needs, and are already what
the engine, the events, and the escalation ladder speak.

### B. Wire literal model names per type — rejected
It ties every type to one vendor's line-up, so each model release edits the
library. It is also ADR-044's rejected per-type pin: a name carries no cost,
capability, or fallback information.

### C. Generate GOAL-TYPES.md's tables from the code — rejected
Most of each row is judgment written for people: what goes in and out, what
counts as proof, why the grant is shaped as it is. Generating the three exact
columns inside hand-written rows is more machinery than comparing them.

### D. Make the document the source and generate the types — rejected
The types carry checks, schemas, and validators that are code.

## Consequences

- Adding or changing a type means editing its row in the same change; the lint
  message contains the text.
- `improve-factory` gets one attempt per goal instead of two before a human sees
  it. An attempt lost to the provider still gets its one retry, which does not
  use the ladder.
- The terraced scan runs every candidate at the type's own band, and
  GOAL-TYPES.md now says so. DESIGN.md describes cheaper candidates and a winner
  deepened at full strength. That is design intent the engine does not yet meet,
  and DESIGN.md changes by human decision, so it is left as written.

## Tradeoffs & risks

- **The bands' meanings are guidance.** The lint proves the document and the code
  agree on a type's band, not that the band is right. Traces do that: a type
  whose escalations always rescue it starts too low.
- **No type runs at low.** The band stays because the catalog, the ladder, and a
  future extraction type can use it; `map-repo`'s move to mid is the evidence that
  exploration does not belong there.
