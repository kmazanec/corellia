---
type: issue
title: "Pluggable observability: an EventSink fan-out (LangSmith-first) + a `corellia logs` CLI"
description: Fan the event log out to external tracing backends via a thin EventSink interface (LangSmith first, OTLP/generic as follow-ons), and add a `corellia logs --follow` CLI for local ergonomics — both reading the existing event log without changing it as the source of truth.
tags: [observability, eventlog, daemon, cli, tracing, langsmith, otel, dx]
timestamp: 2026-06-25
status: fixed-pending-live-proof
kind: idea
severity: medium
---

# Pluggable observability: an EventSink fan-out (LangSmith-first) + a `corellia logs` CLI

## Problem
Corellia's observability today is the **event log itself** (ADR-003): every
decision, tool call, verdict, block, and spend is an append-only `FactoryEvent`
(`src/eventlog/`, ~38 event types). The read-side is good for *post-hoc* analysis
— `scripts/trace.ts` replays a finished JSONL log, and `projections.ts` folds it
into `renderTree` / `costSummary` / `traceStats`. Two gaps:

1. **No way to plug the log into a real tracing backend.** Operators running the
   deployed daemon can't send factory activity to LangSmith, Grafana/Tempo,
   Datadog, Honeycomb, etc. The daemon's `GET /status` is coarse (intent states
   only — running/queued/parked, ADR-026/027) and poll-based; it is not a trace.
2. **No live local view.** During a run there is no streaming window — to watch a
   `live:self` run you must `tail -f out/events.jsonl` and parse JSONL by hand
   (exactly what gets done during bootstrap debugging). `scripts/trace.ts` only
   reads a *finished* log; it has no `--follow`.

This matters more as runs get longer and more autonomous: the factory's whole
value is that it runs unattended, but you currently can't *see* it running except
by tailing a file.

## Evidence
- The single seam that makes this clean: **`EventStore.append(e)` is the one
  choke point** every event flows through (`src/contract/events.ts:121`;
  implemented by `JsonlEventStore`, `PgEventStore`, `InMemoryEventStore`). Every
  event carries `{ type, at, goalId, ... }`.
- The goal tree **is already a trace tree**: `goal-received` opens a node,
  `child-spawned` nests children, `tool-call` / `decided` / `judge-verdict` are
  steps, `emitted` / `blocked` close it. This maps almost 1:1 onto LangSmith's
  nested-run model and onto OTel spans.
- Store selection is already env-driven (`src/daemon/config.ts`: `DATABASE_URL` →
  PG, else `JsonlEventStore` at `CORELLIA_EVENTS_PATH`) — the natural place to also
  wire optional sinks.
- Surfaced while debugging the ADR-034/035 build runs (2026-06-25): every progress
  check meant hand-parsing `out/build-okfN-events.jsonl`. See [docs/log.md](../log.md).
- Re-surfaced 2026-06-28: asked the plain question "is there a simple way to trail
  the logs for an active run?" — the only answer today is `tail -f
  out/<run>/events.jsonl | jq`. There is no `--follow` and no `bin`/CLI at all
  (`package.json` has no `bin`; `scripts/trace.ts` reads a finished log only). The
  live-tail is the smallest, most-requested slice of this issue — see the build-shape
  note below.

## Proposed direction

Two parts, both **reading the event log without changing it as the source of
truth** (ADR-003 holds; the log stays the factory's memory, ADR-019). Core stays
dependency-free (ADR-001) — vendor SDKs live only in optional, separately-wired
adapter modules.

### Part 1 — EventSink fan-out (export to backends)

Add a thin sink interface that the store fans out to *after* a successful append:

```ts
interface EventSink {
  emit(event: FactoryEvent): void;   // best-effort, never throws into the store
  flush?(): Promise<void>;
}
```

- The store calls each registered sink's `emit` after persisting. A sink failure
  is caught and dropped (or logged) — observability must never break the factory's
  durability. Storage (JSONL/PG) is unchanged; sinks are additive.
- Sinks are wired at the **daemon** (`src/daemon/config.ts` / `daemon.ts`) from
  env, not in core. Today's behavior is the implicit `JsonlSink`.
- **LangSmith first** (the primary adapter): map the goal tree to LangSmith's
  run/trace model — each goal → a run (type derived from kind: `chain` for a
  composite, `llm` for a decide/produce/judge, `tool` for a leaf's tool calls),
  child goals → child runs, `usage` → token counts, `judge-verdict` findings →
  run metadata, `blocked` → error status. Gated behind `LANGSMITH_API_KEY`.
- **OTLP / generic as the documented follow-on:** a second adapter mapping
  `FactoryEvent` → OTel spans (goal = span, child-spawned = child span,
  tool/decide/verdict = span events, `usage` → metrics, block → span status). One
  OTLP adapter reaches Grafana/Tempo, Datadog, Honeycomb, etc. — the vendor-neutral
  lingua franca.

The two adapters should derive from the **same event→span mapping** so they don't
drift; consider a small neutral "trace projection" (`projections.ts`-style) that
turns the event stream into abstract spans, with each adapter rendering those into
its wire format.

### Part 2 — `corellia logs` local CLI (developer ergonomics)

> **Shippable on its own, first.** Part 2 (and within it, just `--follow`) is the
> smallest standalone slice and does not depend on Part 1. The repo has no `bin`
> entry today, so this slice also establishes the `corellia` CLI binary that future
> subcommands hang off. Ship `corellia logs --follow` ahead of the sink fan-out if
> the live-tail need is the pressing one.

Graduate `scripts/trace.ts` into a real `corellia logs` subcommand:

- `corellia logs [path]` — the current replay (tree + per-goal trace + cost).
- `corellia logs --follow` / `-f` — **the missing live tail**: stream new events
  as they're appended (poll/`fs.watch` the JSONL; for PG, poll by id), rendering
  the goal tree and per-goal lines incrementally. This is the everyday "watch a
  run" win.
- `--goal <substr>`, `--type <evt>` filters; `--cost` summary; color.
- Reads the same store the daemon writes (respects `CORELLIA_EVENTS_PATH` /
  `DATABASE_URL`), so it works for both `live:*` runs and the deployed daemon.

**Follow-on (not this issue):** a richer interactive **TUI** — a live goal-tree
that updates in place, drill-into-goal, a cost meter, block alerts. Captured here
so it isn't lost; build it separately once `corellia logs --follow` proves the
shape.

## Acceptance hint
- A daemon run with `LANGSMITH_API_KEY` set produces a LangSmith trace whose
  run tree matches the factory's goal tree (goals as nested runs, tool/decide/judge
  steps, token costs), with no vendor SDK imported by `src/` core (only the
  optional adapter module).
- The event log + storage behavior are unchanged; a sink that throws does not break
  a run (the factory still persists and converges).
- `corellia logs --follow` streams a `live:self` run's events live, rendering the
  goal tree + per-goal trace incrementally, honoring `CORELLIA_EVENTS_PATH`.
- The OTLP adapter is specified (event→span mapping) even if implemented as a
  follow-on, so the EventSink interface is proven generic against ≥2 backends.

## Resolution

### Update 2026-12-30 — LangSmith adapter shipped; live proof remains

`src/eventlog/langsmith-sink.ts` exports the goal tree to LangSmith's batch
ingestion API over plain `fetch`, on when `LANGSMITH_API_KEY` is set
(`LANGSMITH_ENDPOINT`, `LANGSMITH_PROJECT`, and `LANGSMITH_WORKSPACE_ID` are
optional). Goals are nested `chain` runs, model steps `llm` runs with token counts
and cost, tool calls `tool` runs, and a blocked goal is in error.

- **One mapping.** `src/eventlog/trace-projection.ts` folds events into goals and
  steps, and both adapters render it. The batching and failure discipline is
  shared too (`src/eventlog/batch-exporter.ts`). The OTLP sink's output on three
  recorded live runs is unchanged by the extraction.
- **The key stays out of sight.** It travels only in the request header, and is
  removed from any diagnostic an HTTP client might quote it in.
- **Nothing is lost at exit.** Closing the store drains the sinks. Before, a run's
  last batch left with the process.
- Tests, all against an injected fetch: `tests/eventlog/langsmith-sink.test.ts`,
  `tests/eventlog/batch-exporter.test.ts`, `tests/daemon/config-sinks.test.ts`.

**Remaining proof:** one run with a real LangSmith key and one with a real OTLP
backend, checking that each trace matches the factory's goal tree. `corellia logs`
still reads only JSONL; following the Postgres log was named here as a follow-on
and is not built.

### Update 2026-07-06 (b) — OTLP adapter shipped; LangSmith remains open

The first concrete vendor adapter is now built, proving the `EventSink` seam
generic against a real backend (≥2 backends: the ndjson debug sink + OTLP).

- **`src/eventlog/otlp-sink.ts`** implements `EventSink`, exporting the goal tree
  over the **OTLP/HTTP JSON** encoding via plain `fetch` (POST
  `<endpoint>/v1/traces`) — **no vendor SDK, no new dependency** (ADR-001). Reaches
  Grafana Tempo, Honeycomb, Datadog, any OTLP collector.
- Folds events to spans per the neutral mapping (goal-received opens; parentId
  nests; tool-call/decided/judge-verdict/step become span events; usage →
  attributes; blocked / blocking emitted → ERROR status). Deterministic
  `node:crypto` ids: 16-byte trace id from the root goalId, 8-byte span id from
  the goalId. `emit()` only buffers; closed spans POST in batches (50 spans / 5 s),
  fire-and-forget; `flush()` drains and marks still-open spans
  `factory.incomplete=true`. Network failures caught, logged once per burst, never
  thrown.
- Env-gated in `buildSinks()`: `CORELLIA_OTLP_ENDPOINT` enables it,
  `CORELLIA_OTLP_HEADERS` (JSON object) carries auth. Honeycomb + Grafana Cloud
  example configs are in `docs/observability.md`.
- Tests: `tests/eventlog/otlp-sink.test.ts` (lifecycle → well-formed OTLP JSON, id
  shapes, parenthood, error status, batching, flush+incomplete, fetch-failure
  discipline) and `tests/daemon/config-sinks.test.ts` (env-gating + header parse).

**Still open:** the **LangSmith** adapter (gated on `LANGSMITH_API_KEY`) — the one
remaining documented-but-unbuilt adapter — and a live-backend proof of a real
daemon run producing a trace whose span tree matches the factory's goal tree.

### Update 2026-07-06 — Part 2 shipped, Part 1 seam shipped, vendor adapters open

Built on `feat/observability` (off `feat/cloud-ready`). Status: **partially-fixed**.

**Shipped — Part 2, the `corellia logs` CLI (in full).**
- A `corellia` CLI binary + dispatcher: `package.json` `bin.corellia` →
  `scripts/corellia.ts`, a tiny subcommand router (each subcommand owns its
  behavior in a `src/` module). Scripts: `npm run corellia`, `npm run logs`.
- `corellia logs [path]` — replay: goal tree + per-goal detail (+ `--cost`),
  reusing the projections (`renderTree`/`costSummary`); `scripts/trace.ts` is now
  a thin adapter over the shared `src/eventlog/render.ts` (no duplicated describe
  logic).
- `corellia logs --follow` / `-f` — the live tail: `src/eventlog/tail.ts` does
  offset-tracked incremental JSONL reads with `fs.watch` + a polling fallback and
  partial-line carry (a half-written append is reassembled, never dropped;
  a shrunk file resets to offset 0). Renders compact one-liners
  (`HH:MM:SS  <goal>  <detail>` carrying tier / tool / verdict / block reason)
  with an optional `--tree` snapshot on each new goal. Honors
  `CORELLIA_EVENTS_PATH`. PG follow is declined honestly when `DATABASE_URL` is
  set ("requires the JSONL store").
- Filters: `--goal <substr>`, `--type <evt>` — dependency-free parsing (no yargs).

**Shipped — Part 1, the EventSink fan-out *seam* (not the vendor adapters).**
- `interface EventSink { emit(event); flush?() }` in `src/contract/events.ts`
  beside `EventStore`.
- `SinkFanoutStore` (`src/eventlog/sink-fanout-store.ts`): a thin store decorator
  — appends to the inner store, then calls each sink's `emit` inside `try/catch`.
  A throwing sink NEVER breaks the append (durability held; ADR-003). Zero change
  to `JsonlEventStore`/`PgEventStore`.
- Wired in `src/daemon/config.ts` `buildStore()`: reads env, wraps the concrete
  store only when ≥1 sink is registered (no behavior change when none).
- ONE concrete sink ships: `StdoutSink` (ndjson) behind `CORELLIA_SINK_STDOUT=1`,
  proving the seam end-to-end with no vendor dep.
- The neutral **event → span mapping** (goal = span/run, child-spawned = child,
  tool-call/decided/judge-verdict = step events, usage = tokens, blocked = error)
  is specified in `docs/observability.md`, enough that the LangSmith and OTLP
  adapters are mechanical.

**Still open (vendor adapters).** The LangSmith adapter (gated on
`LANGSMITH_API_KEY`) and the OTLP/generic adapter are specified in
`docs/observability.md` but NOT implemented — no SDK deps were added (ADR-001).
They register in `buildStore()` the same way `StdoutSink` does. The acceptance
hint's "a daemon run with `LANGSMITH_API_KEY` produces a LangSmith trace" remains
to be built and proven against a live backend.
