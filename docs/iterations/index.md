---
type: index
title: Iterations catalog
description: Date-ordered index of Corellia's build iterations. Each is a migration-style dated directory; this lists them with a one-line description.
timestamp: 2026-06-25
---

# Iterations

Iterations are treated like database migrations: each lives in a directory named
`YYYY-MM-DD-HH-slug` (the prefix is the hour the iteration's work began, from git
history). They are more ephemeral than [ADRs](../adrs/index.md) — a record of how
the build actually unfolded, not a durable decision. Each dir has an `index.md`
(its overview + folded build notes) and, for already-shipped iterations, the
per-feature plans and `BUILD-PLAN-*.md` that drove it.

Newest last (chronological).

| Date · dir | Iteration | Status |
|---|---|---|
| [2026-06-10-01](2026-06-10-01-walking-skeleton/index.md) | 01 — Walking skeleton: the single recursive operation | shipped |
| [2026-06-10-10](2026-06-10-10-substrate/index.md) | 02 — Substrate, gates, listener, flywheel, live brain | shipped |
| [2026-06-10-21](2026-06-10-21-hands/index.md) | 03 — Hands: agentic leaf execution | shipped |
| [2026-06-11-14](2026-06-11-14-eyes/index.md) | 04 — Eyes: repo comprehension + impact-aware splitting | shipped |
| [2026-06-11-17](2026-06-11-17-taste/index.md) | 05 — Taste: real skills, structured emission, intent dial | shipped |
| [2026-06-12-01](2026-06-12-01-loop/index.md) | 06 — The loop closes: self-hosting | shipped |
| [2026-06-12-13](2026-06-12-13-conventions/index.md) | 07 — Layered conventions | shipped |
| [2026-06-12-21](2026-06-12-21-recursion/index.md) | 08 — Recursion (ADR-029): comprehension obeys the split law | landed on main |
| [2026-06-23-00](2026-06-23-00-comprehension-scoping/index.md) | 09 — Comprehension scoping (ADR-029 Dec 2+4); AC-2 + AC-3 proven | proven live |
| [2026-06-24-00](2026-06-24-00-deliver-foreign/index.md) | 10 — AC-4: deliver-to-foreign (cats), clean PR | proven live |
| [2026-06-24-01](2026-06-24-01-gap-audit-tiutni/index.md) | 11 — Gap audit from driving tiutni (external greenfield) | backlog captured |
| [2026-06-24-02](2026-06-24-02-commission-frontdoor/index.md) | 12 — The human→commission front door | shipped |
| [2026-06-24-03](2026-06-24-03-milestone-loop/index.md) | 13 — Building the milestone loop (steps 1–6 + ADR-033) | landed on main |
| [2026-06-25-21](2026-06-25-21-cascade-and-decide-fixes/index.md) | 14 — Cascade + decide-robustness fixes from driving slice C (ADR-037 + mustDecompose re-decide) | landed on main |
| [2026-06-26-00](2026-06-26-00-explore-then-emit-consolidation/index.md) | 15 — Explore-then-emit consolidation (ADR-039): one root cause, three audits, proven live | landed on main |
| [2026-06-27-18](2026-06-27-18-code-quality-patterns/index.md) | 16 — Factory code-quality patterns | landed on main |
| [2026-06-27-21](2026-06-27-21-commission-run-fixes/index.md) | 17 — Commission-run fixes: per-commission ceiling, real broker, refusal floor | landed on main |
| [2026-06-28-20](2026-06-28-20-make-leaf-progress/index.md) | 18 — Make-leaf progress: write-steering, non-isomorphic retry, worktree salvage, repair hints | landed on main |
| [2026-06-30-17](2026-06-30-17-runtime-visual-verification/index.md) | 19 — Runtime/visual verification rung (ADR-042) + judge-input bound (ADR-043) + run observability | landed on main |
| [2026-07-01-16](2026-07-01-16-live-tail-commission-fixes/index.md) | 20 — Acceptance-floor fixes from driving the live-tail commission | landed on main |
| [2026-07-06-19](2026-07-06-19-cloud-ready-wave/index.md) | 21 — The cloud-ready wave: deploy, model catalog, tree deadline, observability, resilience rungs (ADR-044…048) | merged to main |
| [2026-09-23-00](2026-09-23-00-greenfield-criteria-grounding/index.md) | 22 — Greenfield criteria grounding: emit-shaped leaves stop getting file guidance; check vocabulary; spec-grounded greenfield mode | landed; live proof pending |
| [2026-09-23-01](2026-09-23-01-daemon-declared-scripts/index.md) | 23 — Per-tree declared scripts: commission scripts/captures ride the root goal; daemon defaults via env; word-count gets a behavioral smoke check | landed; live proof pending |
| [2026-09-23-02](2026-09-23-02-shell-scope-escape/index.md) | 24 — Shell scope escapes surfaced (scope-escaped event + leaf warning); round commits keep in-scope progress | landed; live proof pending |
| [2026-09-23-03](2026-09-23-03-operator-console-read-side/index.md) | 25 — Operator console, read side: control plane API (Hono + Drizzle, resumable SSE) and a live SPA over the event log; ADR-050/051 | landed; live proof pending |
| [2026-09-23-04](2026-09-23-04-job-queue-and-workers/index.md) | 26 — Job queue and single-job workers (ADR-051 Phase 2): commission and answer from the console, fleet view | landed; live proof pending |
| [2026-09-24-03](2026-09-24-03-fleet-compose/index.md) | 27 — The fleet in containers: control plane image, `fleet` compose profile, `deploy.sh --fleet` | landed; live proof pending |
| [2026-12-30-02](2026-12-30-02-roadmap-wave/index.md) | 28 — The roadmap wave: the open backlog built in parallel slices, contracts frozen first; ADR-052 to ADR-066 | in progress |

Open follow-on work from these iterations lives in [../issues/](../issues/index.md).
