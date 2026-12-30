---
type: adr
title: "ADR-057: search by meaning returns pointers, from vectors keyed by the text they were made from"
description: Leaves can find text only by its words. Add an opt-in `semantic_search` tool that answers a question with ranked pointers. Regions are read from the caller's worktree at every search and vectors are stored under the hash of the region's text, so nothing stored can go stale. An embedding provider sits behind a port, vectors live in files or a plain Postgres table, and ranking is a scan in process, measured fine to about 100,000 regions. Turning it on sends repo text off the machine.
tags: [adr, retrieval, embeddings, knowledge, broker, postgres, privacy]
timestamp: 2026-12-30
---

# ADR-057: search by meaning returns pointers

**Status:** Accepted (built; not yet run against a real embedding model) · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (`Embedder`, `VectorStore`, `VectorLog`)
**Relates to:** ADR-001 (no runtime dependencies), ADR-004 (Postgres substrate),
ADR-016 (one worktree per tree), ADR-017 (per-tree dollar ceiling), ADR-019
(pointers, not bodies; verify on read)

## Context

`search` finds text by its words. A leaf that can describe the code it needs but
not name it either reads widely or misses it. Embeddings close that gap, and bring
three problems: a stored vector goes stale when its text changes, embedding costs
money, and it sends source code to whoever runs the model.

## Decision

### The tool

`semantic_search(query, path?, limit?)` returns one line per region: score,
`path:first-last`, and the symbol or heading. It never returns contents. It needs
the grant that `search` or the retrieval API needs, so judges have it too. Without
a configured provider the broker does not carry it, and a leaf is offered only
tools its broker carries.

### Freshness

A vector is stored under the hash of the text it was made from, never under a path
or a commit. Every search lists and reads the caller's worktree, cuts it into
regions, and looks their hashes up. So a region that moved keeps its vector, a
region that changed has none until it is embedded again, and an uncommitted edit is
the truth for the leaf that made it. Other leaves can write while a search embeds,
so each hit is read once more before it is returned.

Regions follow structure: a declaration with its comment, a document section under
its heading, otherwise a run of lines; at most 60 lines and 4,000 characters.

### What leaves the machine

**Turning this on sends text from the target repo to the embedding endpoint.** That
is why naming a model is required and nothing is inferred from other keys. A local
endpoint keeps the text on the machine. Never sent:

- files the repo ignores, and links;
- paths the credential rules in `src/library/risk.ts` flag, `.env` files, and
  common credential files (`src/library/semantic-search/withheld.ts`);
- any region overlapping something shaped like a credential's value;
- untracked files in an operator's own checkout. A tree's worktree holds only the
  factory's work, so new files there are searched.

Shapes cannot catch every secret: one that looks like ordinary text would be sent.
The `auth` rule in `risk.ts` marks code that is risky to change, not secret, so
authentication source is searchable. The query is recorded in the event log, as
every tool's arguments are.

### The provider

`Embedder` is a port; the real one (`src/brains/embeddings.ts`) is a fetch client
for an OpenAI-compatible `/embeddings` endpoint. The OpenRouter key goes only to
OpenRouter: a different base URL has to name its own key variable.
A queue job searches on the key that pays for its model calls (ADR-053): a job on
an org's key never uses the operator's embedding key, and has no search by meaning
when that is the only key the endpoint takes.

### Storage and the size limit

`VectorStore` answers "nearest among these keys". The one in use scans vectors in
process over a `VectorLog`: a table of `bytea` rows when `DATABASE_URL` is set,
append-only files under the target repo's `.corellia/` otherwise. pgvector is not
assumed; a store that uses it replaces the scan behind `VectorStore`.

Measured with `scripts/bench-semantic-scan.ts` at 1,536 dimensions, on a 4-core
machine that other work kept busy (so these lean slow):

| Regions | Scan per query (median) | Memory |
|---|---|---|
| 10,000 | 46 ms | 67 MB |
| 50,000 | 150 ms | 309 MB |
| 100,000 | 457 ms | 612 MB |
| 200,000 | 1,206 ms | 1,222 MB |

This repo has 6,392 regions, read and cut in 289 ms per search. The first search in a
process also loads its vectors: timed once, outside that script, 50,000 took 3.2 s
from Postgres and 5.8 s from files, where they fill 394 MB.

**Past about 100,000 regions, some fifteen times this repo, replace the scan.**
Memory is the first reason, since every worker process holds its own copy.

### Cost

A tool that pays a provider reports `usage` with its result. The broker records it
on the `tool-call` event, `costSummary` counts it, and the engine debits it from the
tree, so it meets the same ceiling as model calls, checked after the next step. An
endpoint that reports no cost is charged at `CORELLIA_EMBEDDINGS_COST_PER_MTOK`, or
an assumed $0.20 per million tokens. At that rate indexing this repo (about 1.4
million tokens, estimated from its length) is $0.28, once.

One search embeds at most 6 million characters, for at most 90 seconds. Past that it
ranks what it has and says how many regions it could not rank.

## Tradeoffs

- Reading the whole worktree at every search costs time in proportion to the repo.
  In exchange there is no invalidation to get wrong.
- The vector file only grows. It is a cache, safe to delete; Postgres rows unread for
  60 days are removed.
- Searches in one process take turns embedding, so leaves side by side do not pay
  twice for a region. Two processes still can.

## Consequences

- The next step is a run with a real embedding model. Ranking quality, the 90-second
  allowance, and whether leaves read less are untested.
- Any tool can now report provider spend through `usage`.
