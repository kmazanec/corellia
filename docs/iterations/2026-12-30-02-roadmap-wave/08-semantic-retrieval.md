---
type: iteration
title: "28.08 — Semantic retrieval: find a region by what it is about"
description: An opt-in `semantic_search` tool returns ranked pointers from vectors keyed by the text they were made from, so nothing returned is stale. Proven with a stand-in embedder; not yet run against a real one.
tags: [retrieval, embeddings, broker, knowledge, privacy]
timestamp: 2026-12-30
status: fixed-pending-live-proof
---

# 28.08 — Semantic retrieval

Issue: [semantic-retrieval-vector-store](../../issues/semantic-retrieval-vector-store.md).
Decision: [ADR-057](../../adrs/ADR-057-semantic-retrieval.md).

## What landed

- **The tool.** `semantic_search` in `src/library/semantic-search/`: a question in,
  `score path:first-last label` lines out. Offered only when
  `CORELLIA_EMBEDDINGS_MODEL` is set.
- **The provider.** `src/brains/embeddings.ts`, a fetch client for an
  OpenAI-compatible endpoint, behind the `Embedder` port.
- **Storage.** `corellia_region_vectors` in Postgres, or files under the target
  repo's `.corellia/semantic-index/`.
- **Spend.** A tool can report `usage`; it reaches the event, the cost summary, and
  the tree's ceiling.
- **Guidance** in the build, comprehend, and diagnose skills: ask by meaning when you
  can describe it, use `search` when you can name it.

## Decisions made while building

- **Offer only what the broker carries.** The engine used to describe every granted
  tool to the brain, including ones the broker would refuse. Leaving
  `semantic_search` unregistered was therefore not enough to hide it. The learn
  assembly gained `head_sha`, which its skill tells leaves to call and which it had
  been offered without carrying.
- **A repeated search runs again.** Other reads are answered from a cache when
  repeated. This one is not, because an edit anywhere can change its answer.
- **Credentials are looked for in whole files.** Checking each region alone would
  withhold the first piece of a long private key and send the rest.

## Proof

`tests/engine/semantic-search.test.ts` drives a real assembly, git worktree, and
broker, with an embedder that treats synonyms as one word. "where are abandoned carts
removed" returns `reapLeftovers`, which shares no word with it, first; `search` for
those words finds nothing. After an uncommitted edit the old region is not returned
and only the changed one is embedded; a moved region is found where it now is, at no
cost. The same file covers what is never sent. The provider client, both stores, and
the wiring have their own tests.

## What remains

- A run with a real embedding model: ranking quality, how long a first index takes,
  and whether leaves read less.
- Past about 100,000 regions the in-process scan should give way to an index-backed
  store (measured in the ADR).
