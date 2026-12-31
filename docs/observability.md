---
type: reference
title: "Observability: the EventSink fan-out and the event → span mapping"
description: The `corellia logs` CLI (replay + `--follow` live tail), `corellia replay` (today's engine over a recorded run), the `EventSink` fan-out seam that exports the event log to external tracing backends, and the neutral event→span mapping the LangSmith and OTLP adapters render.
tags: [observability, eventlog, cli, replay, tracing, langsmith, otel, sink]
timestamp: 2026-12-30
---

# Observability: the EventSink fan-out and the event → span mapping

Corellia's observability is the **event log itself** (ADR-003): every decision,
tool call, verdict, block, and spend is an append-only `FactoryEvent`. This note
covers the ways that log is *watched*, *re-run*, and *exported* without changing
it as the source of truth:

1. `corellia logs` — the local viewer (replay + `--follow` live tail).
2. `corellia replay` — today's engine run again over a recorded run, to find
   where a rule change makes it behave differently.
3. The `EventSink` fan-out — the seam that ships the log to an external tracing
   backend (LangSmith, OTLP/Tempo/Datadog/Honeycomb).

The core stays dependency-free (ADR-001): the adapters speak each backend's
public HTTP API through plain `fetch`, with no vendor SDK, and are registered in
`src/daemon/config.ts`.

## The `corellia logs` CLI

The `corellia` binary is a tiny subcommand dispatcher (`scripts/corellia.ts`).
Its first subcommand is `logs`, which reads a JSONL log: the path it is given,
else `CORELLIA_EVENTS_PATH`, else `out/events.jsonl`. It does not read the
Postgres log.

```
npm run logs -- [path] [--follow|-f] [--tree] [--cost] [--goal <substr>] [--type <evt>]
# or directly:
npx tsx scripts/corellia.ts logs [path] ...
```

- **Replay (default):** read a finished log and print the goal tree + per-goal
  detail, optionally a `--cost` summary. This is the graduated form of
  `scripts/trace.ts`; both share `src/eventlog/render.ts`.
- **`--follow` / `-f`:** the live tail. Streams new events as compact one-liners
  (`HH:MM:SS  <goal>  <detail>`) as they are appended, with a goal-tree snapshot
  reprinted when a new goal appears (enable with `--tree`). JSONL only — with
  `DATABASE_URL` set, follow declines honestly (Postgres polling by id is a
  possible follow-on).
- **Filters:** `--goal <substr>` narrows to a goal subtree; `--type <evt>` shows
  only that event type (the tree projection still sees every event so the
  snapshot stays complete).

### How `--follow` works

`src/eventlog/tail.ts` tracks a byte offset into the JSONL file and reads only
the bytes appended since the last read. New bytes are detected by `fs.watch`
where the platform delivers change events, with a polling interval (default
250 ms) as an always-correct fallback. A trailing **partial line** — a
half-written append at the tail — is held as a carry and prepended to the next
read, so an event split across two reads is reassembled rather than dropped.
Both the watch path and the poll path funnel through the same offset-advancing
read, and reads are serialized, so a spurious or missed watch event changes only
latency, never correctness. A file that shrinks (rotation/truncation) resets the
offset to 0.

## Re-running a recorded run: `corellia replay`

```
npx tsx scripts/corellia.ts replay <log|root id>
```

The argument is a JSONL log, in which case every run in it is replayed, or the
id of a root goal in the store the daemon and its workers write (Postgres when
`DATABASE_URL` is set). Nothing is appended, no model is called, and no worktree
is opened.

Replay runs the production recursion, attempt loop, step loop, broker, gates,
budgets, and milestone loop (`src/replay/`). The brain, the deterministic checks,
the tools behind the broker, the people who answer briefs, and the clock answer
as the log says they did. Siblings run concurrently, so the recorded interleaving
is imposed; what is compared is the control flow of each goal: the goals and
budgets, risk classes, gate answers, decisions, spawns, steps, tool outcomes,
checks, verdicts and their tiers, repairs, escalations, rounds, blocks, and
reports. The first event that differs is printed beside what the engine does now,
with its position in the log.

| Exit code | Meaning |
| --- | --- |
| `0` | Every run reproduces. A log that was cut off reproduces up to its end. |
| `1` | A run diverges: the engine's rules, or the goal-type library's, have changed. |
| `2` | Nothing to replay: bad arguments, or no such log or root. |
| `3` | No run diverges, but one stops where the next move depends on something the log does not hold. |

A divergence is a finding, not necessarily a fault: a rule changed on purpose
diverges on every older run it would have affected.

**What the log does not hold.** Events record what each call concluded, not
everything it saw, so a clean replay says that the engine still takes the same
turns *given the recorded answers*. It says nothing about prompts, about the
contents of artifacts and tool results, or about spend and timing. In detail:

- An artifact is logged only in the report that delivered it, and integration and
  acceptance verdicts only when golden capture was on. Replay supplies a stand-in
  (a passing verdict, for one that was not logged), and stops with exit code 3
  where the run turned on what the stand-in cannot show.
- A failing split verdict carries the `proposal` it sent back. Logs written
  without that field stop at the first split refused for its structure.
- A check the recorded run did not have is taken to pass, and a repair the engine
  asks for where none is recorded is taken to have failed. The second is printed
  as an assumption.
- A changed choice between tournament or scan candidates is not visible, because
  only the winning candidate is logged. Nor are siblings that could now run
  side by side where the recording ran them in turn.
- The replay starts below the sandbox. Worktrees, commits, the root's emission
  gate, memory, knowledge, and pattern recording are not re-run. A run that mapped
  its repo first is replayed with the maps its log lists, and one that did not gets none.

`corellia conform` asks a different question of the same log: whether the run
kept the runtime's invariants. `corellia calibrate` re-asks a judge about curated
cases. Replay involves no judgement at all.

## The `EventSink` fan-out seam

```ts
interface EventSink {
  emit(event: FactoryEvent): void;   // best-effort, must never throw into the store
  flush?(): Promise<void>;
}
```

- **Placement.** `EventSink` lives in `src/contract/events.ts` beside
  `EventStore`. `SinkFanoutStore` (`src/eventlog/sink-fanout-store.ts`) is a thin
  store *decorator*: it delegates `append` to the inner store, then — only after
  a durable append — calls each sink's `emit` inside a `try/catch`. A sink that
  throws is caught and dropped; **observability can never break the factory's
  durability.** `list` delegates unchanged.
- **Wiring.** `buildStore()` (`src/daemon/config.ts`) registers sinks from env
  and wraps the concrete store only when at least one sink is present (zero
  overhead and zero behavior change when none are). Closing the store drains the
  sinks first, so the last batch of a run is not lost with the process.
- **Reference sink.** `StdoutSink` (`src/eventlog/stdout-sink.ts`) writes each
  event as one NDJSON line. Enable with `CORELLIA_SINK_STDOUT=1`.

## The neutral event → span mapping

The goal tree already *is* a trace tree. `TraceProjection`
(`src/eventlog/trace-projection.ts`) is the one place that says how: it folds the
event stream into goals and steps, and each adapter only encodes those for its
backend, so the adapters cannot drift.

| FactoryEvent | In the trace | Notes |
| --- | --- | --- |
| `goal-received` | **opens a goal** | A root goal starts a trace; a child nests under `goal.parentId`. Name = `goal.title`. |
| `decided`, `produced`, `step`, `judge-verdict`, `repair-applied`, when they carry `usage` | **model step** | Decision kind; step `index` and `outputKind`; `judgeType`, `tier`, `pass`; prescriptions. `usage` is kept on the step and summed on the goal. |
| `tool-call` | **tool step** | `tool`, `outcome` (`ran`/`refused`), `reason`. Never the arguments. |
| `child-spawned` | **event** | Child id, type, and `dependsOn`. The nesting itself comes from the child's own `parentId`. |
| `deterministic-checked`, `judge-verdict` with `pass=false` | sets the goal's **error** | Even before the goal closes. |
| `tier-escalated`, `script-ran`, `capture-ran`, `ceiling-reached`, `budget-exhausted` | **event** | Tier `from`→`to`; command and exit status; capture name and `ok`; spend and limit; exhausted dimension. |
| `blocked` | **closes the goal in error** | `brief.question`, `resolution`. |
| `emitted` | **closes the goal** | ok if `report.blockers` is empty, else in error with the blockers. |
| Everything else on an open goal (`round-*`, `knowledge-*`, `pattern-*`, `worktree-*`, `pr-opened`, …) | **event** | Name and time only. |

A goal runs from its `goal-received.at` to its `emitted`/`blocked` `at`. The log
records when a step finished, never when it began, so a step's start is inferred:
the moment of the goal's previous activity.

Both adapters export through `BatchExporter` (`src/eventlog/batch-exporter.ts`).
`emit()` only buffers; a request leaves at **50 items** or every **5 s**,
whichever comes first, and nothing awaits it. One request is on the wire at a
time and each is abandoned after 5 s. A failure drops its batch and is logged **at
most once per burst**: a success re-arms the next log, so a down backend never
spams the operator. There is no retry, because the event log is the durable
record. Credentials are removed from anything logged. `flush()` drains everything
and marks any goal still open `factory.incomplete=true`.

### OTLP / generic adapter (shipped) — `src/eventlog/otlp-sink.ts`

`OtlpSink` is the second concrete sink, proving the `EventSink` interface generic
against a real backend. It exports the goal tree over the **OTLP/HTTP JSON**
encoding with **no vendor SDK** — plain `fetch` POSTing `resourceSpans` to
`<endpoint>/v1/traces`. One exporter reaches Grafana Tempo, Honeycomb, Datadog,
and any OTLP collector.

**Mapping to OTLP spans** (from the table above):

- A goal is a span: `name = goal.title`, `kind = INTERNAL`,
  `startTimeUnixNano = at`, attributes `corellia.goal.id` / `corellia.goal.type`.
- Parent linkage comes from `goal.parentId` (`parentSpanId = spanId(parentId)`);
  the root goal (`parentId === null`) is the trace root. `child-spawned` is also
  recorded as a span event carrying `dependsOn`.
- Every step, whatever its kind, becomes a **span event** with its fields as
  attributes.
- Any `usage` accumulates onto the span as `corellia.usage.prompt_tokens` /
  `completion_tokens` / `cached_prompt_tokens` / `cost_usd`.
- A failing `judge-verdict` / `deterministic-checked` sets the span's status to
  **ERROR** even before it closes.
- `emitted` **closes** the span (ERROR status carrying `report.blockers` when
  non-empty, else UNSET); `blocked` closes it ERROR with `brief.question` and a
  `corellia.block.resolution` attribute.

**Ids.** Deterministic, no allocation: `traceId = sha256("trace:" + rootGoalId)`
(16 bytes / 32 hex) and `spanId = sha256("span:" + goalId)` (8 bytes / 16 hex),
via `node:crypto` (not a dependency). The trace id is resolved by walking
`parentId` links to the root, so every span in a tree shares one trace id.

A span is exportable **only once closed**, so OTLP batches hold finished goals.

**Config** (env-gated in `buildSinks()`):

| Env var | Effect |
| --- | --- |
| `CORELLIA_OTLP_ENDPOINT` | Presence **enables** the sink. Base collector URL; `/v1/traces` is appended if absent. |
| `CORELLIA_OTLP_HEADERS` | Optional JSON object of `{ header: value }` — how backends pass auth. A malformed value disables auth (with a warning), not the whole sink. |

**Honeycomb:**

```bash
export CORELLIA_OTLP_ENDPOINT="https://api.honeycomb.io"
export CORELLIA_OTLP_HEADERS='{"x-honeycomb-team":"YOUR_API_KEY","x-honeycomb-dataset":"corellia"}'
```

**Grafana Cloud (Tempo, OTLP/HTTP endpoint):**

```bash
export CORELLIA_OTLP_ENDPOINT="https://otlp-gateway-<region>.grafana.net/otlp"
# instanceID:token base64-encoded, per Grafana Cloud's OTLP auth
export CORELLIA_OTLP_HEADERS='{"Authorization":"Basic <base64(instanceID:token)>"}'
```

A local collector (Grafana Tempo, an OpenTelemetry Collector, Jaeger's OTLP
receiver) needs only `CORELLIA_OTLP_ENDPOINT="http://localhost:4318"`.

### LangSmith adapter (shipped) — `src/eventlog/langsmith-sink.ts`

`LangSmithSink` shows a tree as a LangSmith trace over the public batch ingestion
API (`POST <endpoint>/runs/batch`), with **no vendor SDK**.

- A goal is a `chain` run, nested by `parent_run_id` and `dotted_order`. It is
  posted when the goal opens and patched when it closes, so a tree is visible
  while it works.
- A model step is a child `llm` run named for the event or the judge, with
  `usage_metadata` (input, output, cached, and total tokens, and `total_cost`).
  LangSmith sums usage up the trace, so goal runs carry none of their own.
- A tool step is a child `tool` run; a refused call is in error with its reason.
- Everything else is an entry in the goal run's `events`.
- A goal that closes blocked has its `error` set to the question or the blockers.
- Run ids are UUIDv7s derived from the goal id and its start time. Running the
  same root again is a new trace.

Runs carry goal ids, types, and titles, step fields, and blockers. Prompts,
artifact bodies, and tool arguments are never sent.

**Config** (env-gated in `buildSinks()`; the names LangSmith's own SDKs read):

| Env var | Effect |
| --- | --- |
| `LANGSMITH_API_KEY` | Presence **enables** the sink. |
| `LANGSMITH_ENDPOINT` | Optional API base URL, for another region or a self-hosted install. Default `https://api.smith.langchain.com`. |
| `LANGSMITH_PROJECT` | Optional project the runs are filed under. Default: LangSmith's `default` project. |
| `LANGSMITH_WORKSPACE_ID` | Optional; needed when the key belongs to several workspaces. |

### Notification webhook (shipped) — `src/eventlog/notification-sink.ts`

The trace sinks above export *everything* for later inspection. `NotificationSink`
is the complement: a **push** for the small set of moments a human needs to *know
about* right now, so an operator can walk away from the terminal instead of
polling `GET /status`. It POSTs one compact JSON payload per curated event to a
configured webhook (Slack, Discord, ntfy, an email bridge — all speak an incoming
webhook), and ignores every other event.

**The curated event set** — the only events that fire a POST:

| Event | Payload `kind` | Salient fields |
| --- | --- | --- |
| `blocked` | `blocked` | `question`, `resolution`; while the question is still open (`resolution: park`) also `options`, `deadline` (absolute ms), `onTimeout`, `answerRoute` (`/intents/<id>/answer`) |
| `parked` | `parked` | `question`, `deadline` (from `ttlMs`), `answerRoute` |
| `resumed` | `resumed` | `answer` |
| `pr-opened` | `pr-opened` | `url`, `branch` |
| `emitted` **at a tree root** | `tree-done` / `tree-failed` | `blockers` when failed |
| `partial-delivered` | `tree-partial` | `blockedModules` |
| `memory-conflict` with resolution `escalated` | `memory-conflict` | none beyond `text`; the claims stay in the log (ADR-060) |

Every payload also carries `goalId`, `at`, and a ready-to-render `text` one-liner
(the field most webhook bridges display directly). A tree terminal notifies **only
for the root goal** (`goal.parentId === null`, tracked from `goal-received`), never
for a child emitting its report on the way up.

**Failure discipline** mirrors the OTLP sink: `emit()` never blocks a run (the POST
is fire-and-forget under a short timeout, default 5 s), every network error is
caught and logged **at most once per burst**, and the sink never throws into the
fan-out. There is **no retry** — a notification is best-effort and the durable
record is always the event log; observability never blocks durability.

**Config** (env-gated in `buildSinks()`):

| Env var | Effect |
| --- | --- |
| `CORELLIA_NOTIFY_WEBHOOK` | Presence **enables** the sink. The URL every payload is POSTed to. |
| `CORELLIA_NOTIFY_HEADERS` | Optional JSON object of `{ header: value }` for webhook auth (a token, a shared secret). A malformed value disables auth (with a warning), not the whole sink — the same lenient parse as `CORELLIA_OTLP_HEADERS`. |

```bash
export CORELLIA_NOTIFY_WEBHOOK="https://hooks.slack.com/services/T000/B000/XXXX"
# optional auth, e.g. a bearer token or a shared secret the receiver checks:
export CORELLIA_NOTIFY_HEADERS='{"Authorization":"Bearer YOUR_TOKEN"}'
```

### Watch a run in Jaeger (bundled, profile `observe`)

`compose.yaml` carries an optional **`observe` profile** that adds a Jaeger
all-in-one container — the cheapest graphical view of a run, no external backend
needed. It is a profile, so a plain `docker compose up` stays two containers
(daemon + postgres) and default deploys are unchanged.

```bash
CORELLIA_OTLP_ENDPOINT=http://jaeger:4318 docker compose --profile observe up
# then open the Jaeger UI:
open http://localhost:16686
```

The daemon's OTLP sink posts straight to Jaeger's in-network OTLP/HTTP receiver
(`http://jaeger:4318`), and every goal, attempt, and judge verdict appears as a
trace waterfall. All-in-one is **in-memory only** — a fresh start drops prior
traces; it is a live-watch surface, not durable storage. For a durable/production
backend, point `CORELLIA_OTLP_ENDPOINT` at Honeycomb or Grafana Tempo (above); the
`observe` profile deliberately does **not** ship in the production `compose.deploy.yaml`.
