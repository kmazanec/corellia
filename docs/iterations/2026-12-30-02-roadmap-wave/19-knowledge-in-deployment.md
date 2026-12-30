---
type: iteration
title: "28.19 — Repo knowledge in deployment: mapped once, reused by every worker"
description: The daemon and the queue workers now map a repo before they plan. Knowledge is filed under the repo's name at the commit the engine saw, read through each job's own store, and held to a third of a tree's budget. The live comparison with and without it is ready to run.
tags: [knowledge, coverage-gate, comprehend, worker, daemon, budget, replay, tenancy, adr-065]
timestamp: 2026-12-30
status: landed; measured comparison pending
---

# 28.19 — Repo knowledge in deployment

Decision: [ADR-065](../../adrs/ADR-065-knowledge-follows-the-repo.md). Issue:
[knowledge-gate-off-in-deployment](../../issues/knowledge-gate-off-in-deployment.md).

## What landed

| Piece | Where |
|---|---|
| The name knowledge is filed under | `knowledgeKey` in `src/memory/repo-key.ts` |
| Finding it, and whether it still holds here | `src/engine/filed-knowledge.ts` |
| Repo, commit, and region stamped by the engine | `persistLearnArtifact` in `src/engine/assembly.ts` |
| The share of a tree that learning may use | `src/engine/comprehension-purse.ts` |
| Skipped or failed learning becomes a finding | `src/engine/split-round.ts`, `dive-floor-handoff.ts` |
| Wiring bound with each job; the switch | `src/daemon/job-engine.ts`, `learnsRepoFirst` in `config.ts` |
| Replay of runs that mapped first | `src/replay/recorded-tree-state.ts` |
| "Mapping the repo first" | `src/eventlog/render.ts`, the console's `describe-event.ts` |
| The comparison | `examples/live-knowledge.ts`, `commissions/logs-since.ts` |

## Settled while building

- A live run on a small model filed a map whose commit was a tool-call id. The model is
  no longer asked for the repo or the commit, and what it writes for them is replaced.
- A tree with uncommitted changes in what it read stamps `<commit>+uncommitted`.
- Each part of a split map was filed as if it were the whole map, which is what a later
  job would have read had the merge failed. Only the merged map is filed now.
- A region dive went stale with every commit to the repo. It now holds until its region
  or a file it cites changes.
- The gate checked every artifact on file at each split, and made again ones that nobody
  in the split would read. It checks only those the split needs.
- The same region asked for twice, or two regions with one short name, gave a split two
  children with one id. The split was then refused.
- A split held to a signed pattern looked different once maps were put ahead of it. The
  children the gate added are left out of the pattern's key.

## Proof

- `tests/daemon/worker-knowledge.test.ts` runs the real worker, queue, clones, and
  Postgres log with a scripted model. The second job on a repo reuses the first one's
  map, from a different clone on a different worker, and spends nothing on mapping. Two
  orgs' checkouts that nothing on disk tells apart do not share one. The switch works,
  and a $1 job maps nothing and still opens its PR.
- `tests/integration/learned-provenance.test.ts`: made-up, missing, merged, and
  uncommitted provenance. All five cases failed before the change.
- `tests/replay/replay-knowledge.test.ts`: runs with maps, without them, under a signed
  pattern, and stopped by the purse's money or time replay to the end.
- `examples/live-knowledge.ts` was run end to end against a scripted model.

## What remains

- The measured comparison: `npm run live:knowledge -- logs-since`, at most $20. The
  default stays on until it says otherwise.
- The prices the purse uses ($0.50 a map, $0.15 a dive) are from a few recorded runs.
  The comparison's logs hold better figures.
