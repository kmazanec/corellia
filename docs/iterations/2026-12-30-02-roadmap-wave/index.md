---
type: iteration
title: "28 — The roadmap wave: build out the open backlog in parallel slices"
description: One coordinated wave over every open and partially-fixed issue — shared contracts frozen first, then independent slices built in parallel worktrees and merged onto one branch.
tags: [roadmap, orchestration, contracts, control-plane, credentials, triage, retrieval, memory, greenfield]
timestamp: 2026-12-30
status: in progress
---

# 28 — The roadmap wave

## Source

Keith's goal: build out the remaining roadmap and say what else a truly
autonomous, self-organizing factory needs. The backlog in
[docs/issues/](../../issues/index.md) is the roadmap.

## Shape of the wave

The factory's own rule, applied to its own construction: **shared shapes freeze
first.** One commit fixes every shape two or more slices touch, and only then do
the slices fan out.

| Frozen shape | Where |
|---|---|
| Events for proposals, signals, merges, external facts and assets, memory governance, review manifests, criterion amendments, repo status | `src/contract/events.ts` and its parser |
| Proposals (the triage queue is a projection of the log, not a table) | `src/contract/proposal.ts` |
| Per-job credentials and the provider that resolves them | `src/contract/credentials.ts` |
| Job kind, owner, and key source | `src/contract/jobs.ts` and all three queue implementations |
| External facts, acquired assets, review manifest | `src/contract/external-fact.ts`, `src/contract/review.ts` |
| Grants `asset.fetch` (make types only) and the `semantic_search` tool | `src/contract/tool.ts`, `src/library/constitution.ts` |
| Secret sealing, GitHub App signing, and per-repo token minting | `src/credentials/` |
| The control plane's tables (App, orgs, users, memberships, sessions, org keys, repos, envelopes) | `src/substrate/control-plane-schema.ts`, mirrored in `console/server/src/db/schema.ts` |

## Slices

- [00 — The milestone loop, proven live](00-milestone-loop-live-proof.md)
- [01 — GitHub App identity](01-github-app-identity.md)
- [02 — Per-job credentials](02-per-job-credentials.md)
- [03 — The improvement loop on the job queue](03-improvement-loop-on-the-queue.md)
- [04 — Four deterministic gates](04-gates.md)
- [05 — The outside world](05-external-world.md)
- [06 — Greenfield scaffold and deploy kit](06-greenfield-and-deploy-kit.md)
- [07 — The factory runs its own backlog](07-factory-runs-its-own-backlog.md)
- [08 — Semantic retrieval](08-semantic-retrieval.md)
- [09 — Observability and replay](09-observability-and-replay.md)
- [10 — Memory governance](10-memory-governance.md)
- [11 — Org settings and the repo registry](11-org-settings-and-repo-registry.md)
- [12 — Repo-agnostic workers](12-repo-agnostic-workers.md)
- [13 — Listener channels and triage](13-listener-channels.md)
- [14 — The loop tells the truth](14-the-loop-tells-the-truth.md)
- [15 — Console work views](15-console-work-views.md)
- [16 — The structure flywheel](16-the-structure-flywheel.md)
- [17 — Spend caps and metered billing](17-metered-billing-and-caps.md)
- [18 — Console settings screens](18-console-settings-screens.md)
- [19 — Repo knowledge in deployment](19-knowledge-in-deployment.md)
- [20 — Two security reviews, and what they changed](20-security-reviews.md)
- [21 — Bounded events and per-file diffs](21-bounded-events-and-diffs.md)
- [22 — The key a job ran on, and removing a repo](22-the-jobs-key-and-removing-a-repo.md)
- [23 — Seeing a pull request through](23-seeing-a-pull-request-through.md)
