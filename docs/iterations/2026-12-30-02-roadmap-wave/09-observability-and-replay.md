---
type: iteration
title: "28.09 — Observability and replay"
description: The LangSmith trace adapter over one shared trace projection, `corellia replay` to find where today's engine departs from a recorded run, and outcome labels that reach the Postgres log and the whole tree.
tags: [observability, eventlog, tracing, langsmith, replay, golden, calibration]
timestamp: 2026-12-30
status: landed, live proof pending
---

# 28.09 — Observability and replay

Issues: [observability-pluggable-tracing](../../issues/observability-pluggable-tracing.md),
[ride-along-items](../../issues/ride-along-items.md) (the replay harness), and
[golden-outcome-labels](../../issues/golden-outcome-labels.md).
Reference: [docs/observability.md](../../observability.md).

## What landed

- **LangSmith adapter** (`src/eventlog/langsmith-sink.ts`), on when
  `LANGSMITH_API_KEY` is set. It and the OTLP sink render one
  `TraceProjection` and send through one `BatchExporter`. Closing the store now
  drains the sinks.
- **`corellia replay <log|root id>`** (`src/replay/`). Today's recursion, attempt
  loop, step loop, broker, gates, budgets, and milestone loop run again with the
  recorded answers, in the recorded order. The first control-flow event that
  differs is reported, with a non-zero exit.
- **Outcome labels** use the daemon's store selection, so they reach the Postgres
  log, and cover the labelled goal's subtree unless a nearer label overrides.

## Decisions

- **Replay is control flow given recorded answers, and says so.** The log holds
  no prompts, no tool output, and no artifact that was sent back. Where a rule
  needs one, replay stops with its own exit code (3) and names the missing input,
  so a gap in the log is never reported as an engine change.
- **One recording was added.** A failing split verdict now carries the `proposal`
  it sent back (optional, on `judge-verdict`). Without it no run with a refused
  split could be replayed past that point.
- **One engine seam was added.** `runCriterion` lets the caller supply how an
  acceptance criterion is run. The production engine leaves it unset.
- **The LangSmith variables keep the vendor's names**, so an environment already
  set up for LangSmith works unchanged.

## Proof

- `tests/replay/`: a scripted run recorded through the real engine and broker
  replays clean. A changed failure-routing rule, a withdrawn grant, and an order
  the engine can no longer produce are each reported at the right event.
- Three recorded live runs: two reproduce in full (33 and 345 events). The third
  diverges at its first split, because judge children are now pruned from a
  split, a rule that landed minutes after it was recorded. Against the engine
  that recorded it, it reproduces in full (68 events).
- LangSmith and the exporter are tested against an injected fetch only.

## What remains

- A run traced to a real LangSmith workspace, and one to a real OTLP backend.
- An operator labelling real verdicts from a merged or rejected PR.
- `corellia logs` and `corellia conform` still read only JSONL.
