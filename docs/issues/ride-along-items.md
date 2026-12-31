---
type: issue
title: "Ride-along items (small, any iteration)"
description: A cluster of small, unbuilt enhancements the roadmap parked as fit-any-iteration ride-alongs.
tags: [ride-along, future-work, roadmap]
timestamp: 2026-06-25
status: fixed-pending-live-proof
kind: future-work
severity: low
---

# Ride-along items (small, any iteration)

## Problem
A set of small, individually-tiny enhancements were parked in the roadmap as
"ride-along items (small, any iteration)" — none large enough for its own iteration,
none yet built. They are collected here so they are not lost when the roadmap is
deleted:

- **Pattern-trust ceremony CLI** — a CLI surface for the pattern-trust ceremony.
- **Risk-sensitivity segment matching** — segment matching for risk sensitivity.
- **pgvector / relevance retrieval** — relevance retrieval over the substrate
  (related to the deferred "semantic retrieval" non-goal).
- **Decision-brief notification surface** — a surface to notify on decision briefs.
- **Replay harness over the event log** — replay tooling over the event log
  (related to the deferred "full replay tooling" non-goal).

(The roadmap noted decide-phase metering already graduated into F-35, so it is not
listed here.)

## Evidence
the roadmap (now folded into docs/iterations/index.md + docs/issues/) "Ride-along items (small, any iteration)" section. The roadmap is
being deleted; these bullets were future/unbuilt.

## Proposed direction
Each is small enough to ride along with an unrelated iteration when convenient.
Split out into its own issue if/when one grows or is scheduled.

## Acceptance hint
Each ride-along item is either built into some iteration or promoted to its own
tracked issue; none is silently dropped with the roadmap.

## Resolution

**2026-09-23 — partially-fixed.** Backlog audit (2026-09-23): the pattern-trust CLI (`corellia patterns|trust|distrust`) and the decision-brief notification sink (`src/eventlog/notification-sink.ts`) are built; replay is partial (`corellia logs`, `conform`, `calibrate`, no general replay harness). Remaining: path-segment risk matching (`src/library/risk.ts` still matches substrings) and pgvector.

**2026-12-30 — risk-sensitivity segment matching landed.** `src/library/risk.ts` matches
patterns by path segment and by whole word, so `author/` no longer matches `auth`, while
`src/auth/`, `UserAuth.ts`, and `oauth.ts` still do. A trailing `*` matches a word stem.

**2026-12-30 — the replay harness landed:** `corellia replay
<log|root id>` (`src/replay/`) re-runs today's engine over a recorded run, given
the recorded brain, check, and tool answers, and reports the first control-flow
event that differs, exiting non-zero. What it compares, and what the log does not
hold, is in [docs/observability.md](../observability.md).

**2026-12-30 — fixed-pending-live-proof.** Relevance retrieval landed as
`semantic_search` (ADR-057). It ranks with an in-process scan, which serves to about
100,000 regions, so pgvector is not needed below that size. Every item is now built.
What is left to prove is tracked by
[semantic-retrieval-vector-store](semantic-retrieval-vector-store.md) and
[observability-pluggable-tracing](observability-pluggable-tracing.md).
