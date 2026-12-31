---
type: adr
title: "ADR-010: Risk gates fail-safe; 'high' gates, 'medium' records (v1 policy)"
description: High and type-gated risk hits an authority gate that is default-denied without a handler; medium risk is recorded but not gated, keeping the gate from becoming noise.
tags: [adr, risk, gating, fail-safe, authority]
timestamp: 2026-06-10T21:16:39-05:00
---

# ADR-010: Risk gates fail-safe; 'high' gates, 'medium' records (v1 policy)

**Status:** Accepted · **Date:** 2026-06-10 (decided iteration 2; recorded retroactively) · **Stretch:** no · **Contract:** no
**Supersedes:** none · **Superseded by:** none

## Context

DESIGN.md computes instance risk from scope × sensitivity and gates on type ∨
instance. Implementation needed concrete policy: which risk classes gate, what
happens with no human attached, and how sensitivity is matched.

## Options considered

- High + type-gated → authority gate, default-denied without a handler;
  medium → recorded, not gated — chosen.
- Gate medium too — rejected for v1: with substring sensitivity matching
  (below), medium fires often enough to make the gate noise, and noise
  trains the operator to rubber-stamp.
- Default-allow when no authority handler is attached — rejected outright:
  a fail-open authority gate is not an authority gate.

## Decision

`classifyRisk` runs over declared scope at goal entry and over the **actual**
artifact paths at emission (scope escape cannot bypass it). Goals classified
'high' — or whose type is statically `gated` — hit the authority gate, which
**fails safe**: no installed authority means denied. 'medium' is recorded as
an event for trace analysis but does not gate, explicitly marked as v1 policy
in code. The constitution lint runs at Engine construction, rejecting library
violations before any goal runs.

## Rationale

The authority gap is "consequences outrun what any eval can underwrite" — a
gate that opens when nobody's listening underwrites nothing. The
medium-records policy buys signal (traces show what medium *would* gate) for
the earned-autonomy tuning the design calls for, without paying noise now.

## Tradeoffs & risks

- Sensitivity matching is substring-based and over-gates (`author.md` matches
  `auth`) — conservative direction, named sharp edge, segment-boundary
  matching is the tuning pass.
- 'medium' not gating means a misclassified high-risk instance can pass with
  only a record. Mitigated by type-level `gated` as the static backstop.

## Consequences for the build

- **Source of truth:** `src/library/risk.ts` (classifier + default
  sensitivity), authority gate + emission re-check in `src/engine/engine.ts`,
  `src/library/constitution.ts` (lints).
- Tuning sensitivity or promoting 'medium' to gating is policy-table work,
  not engine work — keep it that way.

## Amendment (2026-12-30): the gate asks before it denies

No front door ever installed an authority, so every gated goal was denied and the
gate had no way to open. It still fails safe, and now it asks first.

- **The order.** An `onGate` handler given to the engine rules first, then the grants
  a person has given this commission. If neither has ruled, the gate asks
  ([ADR-008](ADR-008-listener-owns-brief.md)) and denies at the deadline. With nobody
  to ask, it denies at once.
- **What is asked.** The brief names the sensitive paths, or the gated type, that the
  goal wants (`DecisionBrief.authority`). `grant` answers it, alone or with a note
  after punctuation. Any other answer is a refusal.
- **What a grant covers.** Those paths and everything under them, and those types, for
  every goal of that commission. It is not tied to one goal id, because the work
  starts again after an answer and may be split differently. A second question adds to
  the first grant. Commissioning the same id afresh starts with none.
- **What is recorded.** `gate-decision` for each goal let through or refused; nothing
  while the question is open.

Sensitivity is matched on whole path segments and words, not substrings, so
`author.md` no longer matches `auth` (`src/library/risk.ts`).
