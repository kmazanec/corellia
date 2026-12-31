---
type: index
title: Corellia docs
description: Top-level index of Corellia's documentation, organized as an OKF (Open Knowledge Format) bundle.
timestamp: 2026-06-25
---

# Corellia documentation

This `docs/` tree is an [OKF](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)
(Open Knowledge Format) bundle: every doc is a markdown file with a `type`
frontmatter field, and the reserved filenames `index.md` (a catalog) and `log.md`
(a reverse-chronological history) carry their OKF meanings.

## Durable design (long-lasting)

- [PRD.md](PRD.md) — the product requirements: what Corellia is and must do.
- [ARCHITECTURE.md](ARCHITECTURE.md) — the system architecture overview.
- [adrs/](adrs/index.md) — Architecture Decision Records (the durable decisions).
- [container.md](container.md) — container/packaging reference.
- [deploy.md](deploy.md) — deploying and operating the factory on a host.
- [observability.md](observability.md) — the event-log CLI, the export sinks, and
  the event-to-span mapping.

The machine-enforced rules live in `src/library/constitution.ts`; the factory's
own design intent lives in the repo-root `DESIGN.md` and `GOAL-TYPES.md`.

## The build, as it happened

- [log.md](log.md) — reverse-chronological change log (replaces the old STATUS.md).
- [iterations/](iterations/index.md) — date-prefixed, migration-style iteration
  records. More ephemeral than ADRs.

## Open work

- [autonomy.md](autonomy.md) — a ranked plan for what would make the factory run
  itself, with each item filed as an issue.
- [issues/](issues/index.md) — ephemeral backlog of ideas, bugs, and future work,
  each with a lifecycle status (`open` → `partially-fixed` →
  `fixed-pending-live-proof`). Issues are destroyed once implemented and proven
  (turned into iterations, ADRs, and code).
- [temporary-design-implementation-review-plan.md](temporary-design-implementation-review-plan.md)
  — planning note from a June 2026 review, kept until its items are triaged.

## Where a finding goes

| The statement | Its home |
|---|---|
| A design decision later work must respect | an ADR, `adrs/ADR-NNN-<slug>.md`, with a `## Decision` |
| Work that is not done: a bug, an idea, a follow-on | an issue, `issues/<slug>.md`, with a `## Problem` and an `## Acceptance hint` |
| How a piece of work unfolded, with its evidence | an iteration record, `iterations/YYYY-MM-DD-HH-<slug>/index.md` |
| That work landed | one dated entry in `log.md`, pointing at the record that has the detail |

The rule is data in `src/library/doc-routing.ts`. `npm run lint` fails on a
document whose type, place, or sections say it belongs in another home, on a
catalog (`index.md`) that omits a document in its directory or lists one that is
gone, and on a log whose dates run out of order.

## How these relate

A captured intent starts as an **issue**. When picked up, it is built as an
**iteration** (which may produce one or more **ADRs** for durable decisions).
Whoever lands the work moves the issue in the same change — its status and
`## Resolution` section while proof is outstanding, deletion once it is done
([lifecycle](issues/index.md#lifecycle); `npm run lint` fails on drift, ADR-035).
Completed work is recorded in the **log** with a pointer to the iteration/ADR
that owns the detail. The factory does all of this itself: a goal files or
updates an issue with a brokered tool, `corellia commission <slug>` commissions
one, and delivery writes the iteration record, the catalog rows, and the log
entry (ADR-034). The `commission` and `create-issue` skills (under
`.claude/skills/`) are the same steps for a person working by hand.
