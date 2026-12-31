---
type: iteration
title: "28.05 — The outside world: vendored files and cited facts"
description: fetch_resource and ground-fact, built on the frozen external-fact shapes, with declared needs checked mechanically and one guarded fetch under every tool that reaches out.
tags: [engine, tool, web, security, knowledge, grounding, goal-type]
timestamp: 2026-12-30
status: landed, live proof pending
---

# 28.05 — The outside world

Issues: [external-asset-acquisition](../../issues/external-asset-acquisition.md),
[ground-fact-external-knowledge](../../issues/ground-fact-external-knowledge.md).
Decision: [ADR-058](../../adrs/ADR-058-external-world.md).

## What landed

- **One guarded fetch** (`src/engine/guarded-fetch.ts`, `web-security.ts`,
  `web-transport.ts`). `web_fetch` and `web_search` moved onto it. Moving them
  closed real gaps: the vetted DNS answer was not the one connected to, the size
  limit applied after the body was buffered, a stalled body had no deadline, and
  several spellings of private IPv6 addresses passed.
- **`fetch_resource`** (`src/engine/external/fetch-resource.ts`), granted to
  `implement`, with the host list in `host-allow-list.ts`.
- **`ground-fact`** (`src/library/types/research.ts`), its citation gate
  (`src/library/fact-citation.ts`) and its card in GOAL-TYPES.md.
- **Declared needs** (`src/contract/external-needs.ts`): on the commission and on a
  child's spec, validated at the front door and at the split, checked by
  `src/library/declared-needs-checks.ts`.
- **Facts on record** (`src/eventlog/external-world.ts`,
  `src/engine/external/fact-ledger.ts`): projected, re-read when old, minted as
  lookups when missing (`grounding-children.ts`), handed to the goals that rely on
  them (`memories.ts`).
- **Binary files** survive to the pull request and are described by size and digest
  wherever files are quoted (`src/engine/file-body.ts`).

## Decisions made while building

- **Only `implement` holds `asset.fetch`.** `freeze-contract` and `characterize`
  write shapes and tests; neither vendors files.
- **Lookups are minted by the factory, not planned by the model.** The decomposer
  only has to name the value. A lookup it plans anyway is used, not duplicated.
- **The commission's needs count as criteria** in the round assessment, and never
  replace them: with no frozen criteria a round still cannot be done.
- **One additive event, `fact-checked`.** Without it a re-check would leave no
  trace, and every later tree would fetch the same page again.
- **The pre-push check fails closed.** A diff over a megabyte raised an error that
  was read as an empty, clean diff. Vendored data would have hit that every time.

## Proof

Hermetic, no network and no model calls. `tests/engine/external-world-tree.test.ts`
runs a commission through the whole engine with the real goal types against a real
repo: the value reaches the code only through the recorded fact, the file is
committed byte for byte, an invented citation stops the builder before it writes,
and a recalled value fails the round. Around it: the fetch guards
(`guarded-fetch`), the tool through the real broker (`fetch-resource`), the
citation rules (`fact-citation`), freshness and minting (`external-facts`), and a
push to a real bare remote (`vendored-files`).

## What remains

- A live run: a commission that vendors one real file and grounds one real value.
- The judge half is prompt text. Nothing measures how often `critique-code`
  catches an undeclared constant; that needs golden cases.
- The console's commission form does not offer `external`.
- A fact cannot be cited from a PDF or a page that needs scripts to render.
