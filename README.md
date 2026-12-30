# Corellia

A recursive software factory. Every unit of work — a PRD, a design, a diff,
a renamed symbol — is a typed **goal**. One recursive operation drives the whole
machine: receive a goal, decide (satisfy it directly, split it into children, or
block on a human decision), evaluate the result through a deterministic gate and
an LLM judge, repair on prescription, escalate on persistent failure, and emit a
typed report upward. The factory's memory, metrics, and visualizations are
pure projections of an append-only event log — there is no other state.

Full specification: [DESIGN.md](DESIGN.md) · [GOAL-TYPES.md](GOAL-TYPES.md)

---

## Quickstart

```bash
npm install

# Run all tests
npm test

# Run the end-to-end demo (writes to out/greeting/)
npm run demo

# Typecheck
npm run typecheck
```

The demo scripts a complete run of a `deliver-intent` goal ("Ship a greeting
CLI") through split, dependency sequencing, deterministic checks,
`critique-code` judge, the repair rung, and `judge-integration`. Console output
includes the running CLI, the goal tree, trace stats, and a control-loop
summary.

---

## Module map

| Module | What it is |
|---|---|
| `src/contract/` | The frozen type layer — the one handoff schema every layer is built on. No engine or brain logic here. |
| `src/engine/` | The recursive engine (`engine.ts`) and pure budget accounting (`budget.ts`). Drives receive → decide → attempt-loop → repair → integrate → emit. |
| `src/eventlog/` | The append-only event stores (`JsonlEventStore`, `InMemoryEventStore`) and pure projection functions (`renderTree`, `traceStats`, `projectMemory`). Every read-model is a fold over the log. |
| `src/memory/` | Memory as a fold over the log: relevance, credit, the contradiction check on write, and consolidation (ADR-060). Operated with `corellia memory` and `corellia consolidate`. |
| `src/flywheel/` | The structure flywheel: the shape of a goal, the key of a split memo, which split is offered or ready to sign, and counting splits when a tree ends (ADR-011). Operated with `corellia patterns` and `corellia trust`. |
| `src/library/` | The starter set of goal-type definitions (`starterTypes()`), the deterministic check library (`checks.ts`), and `createRegistry()`. |
| `src/brains/` | `ScriptedBrain` (deterministic, for tests and demos) and `LlmBrain` (any OpenAI-compatible endpoint). |
| `src/substrate/` | Durable stores on PostgreSQL (events, patterns, vectors) and the job queue workers claim from (ADR-051, ADR-056). |
| `src/listener/` | The front door: admits commissions, issues, and answers, and commissions improvement jobs. |
| `src/daemon/` | The two processes that run the factory: the single-repo daemon and the queue worker. |
| `src/workspace/` | The clones a worker keeps of the repos it serves: fetch, install, evict, and delete once the repo is removed (ADR-064). |
| `src/credentials/` | Each job's GitHub token and model key, sealed at rest (ADR-053). |
| `src/triage/` | Findings, merges, failing CI, and issues turned into proposals a person decides on (ADR-055). |
| `src/pull-requests/` | Where each pull request the factory opened stands, when it is revised, and how it ended (ADR-066). |
| `src/replay/` | `corellia replay`: runs a recorded log through today's engine and reports where it differs. |
| `console/server/` | The control plane (ADR-050/051): a read-model over the event log served as a typed REST + SSE API. Its own npm workspace; the factory never imports it. |
| `console/web/` | The operator console SPA (React + Vite) in the Plate aesthetic: live job ledger, goal tree, trace, inspector, artifacts, goal-type stats, the work the factory proposes, the pull requests it opened, and the settings of orgs, repos, and the factory. |

---

## Substrate

The factory's event log and pattern store can be backed by PostgreSQL for
durability across restarts. The SQL substrate provides one authoritative store
per process: writes are serialized through pg's connection pool, and
`bigserial` row order is the canonical append sequence.

**Rationale.** A JSONL file is sufficient for single-process demos. Once the
engine fans out across processes or restarts, you need a store that (a) gives
every writer a stable ordering key without coordination and (b) lets the
pattern flywheel accumulate across runs. PostgreSQL gives both: `INSERT`s are
totally ordered by the WAL, and `ON CONFLICT DO UPDATE` counts every tree when
several workers finish at once.

**JSONL and in-memory remain the default** for tests, demos, and offline use.
`PgEventStore` and `PgPatternStore` are opt-in — wire them in when you deploy.

### Starting Postgres with docker-compose

```bash
docker compose -f docker-compose.yml up -d postgres
```

This starts Postgres on port `54329` (non-standard to avoid colliding with any
local Postgres on the default 5432).

> **Note:** The `-f docker-compose.yml` flag is required because Docker Compose v2
> prefers `compose.yaml` when both files are present. Without it, `docker compose up`
> picks up `compose.yaml` (the full daemon stack) instead of the dev-only Postgres helper.

### DATABASE_URL convention

```
DATABASE_URL=postgres://postgres:corellia@localhost:54329/postgres
```

Pass this to any process that constructs a `PgEventStore` or `PgPatternStore`.
Both accept either a connection string or a pre-configured `pg.Pool`.

Call `ensureSchema()` once at startup before the first append or record.

### Running the integration tests

```bash
docker compose -f docker-compose.yml up -d postgres
DATABASE_URL=postgres://postgres:corellia@localhost:54329/postgres npx vitest run tests/substrate
```

Without `DATABASE_URL` the Pg test suites are skipped automatically via
`describe.skipIf`, so `npm test` stays green for contributors without a
database.

---

## First live run

Runs a real `deliver-intent` goal ("Ship a word-count CLI") through OpenRouter.
The factory splits the goal, implements the
artifact, judges it, and optionally repairs it — all via live LLM calls.

**Setup**

```bash
cp .env.example .env                     # then fill in OPENROUTER_API_KEY
# (real environment variables always win over .env values;
#  `export OPENROUTER_API_KEY=sk-or-...` works too)

# Optional, in .env or exported: pin specific model versions
# CORELLIA_MODEL_LOW=deepseek/deepseek-v4-flash
# CORELLIA_MODEL_MID=deepseek/deepseek-v4-pro
# CORELLIA_MODEL_HIGH=qwen/qwen3-235b-a22b
```

**Search by meaning (optional).** Set `CORELLIA_EMBEDDINGS_MODEL` and leaves get a
`semantic_search` tool that finds code and docs by what they are about, alongside
the exact-match `search`. It sends text from the target repo to the embedding
endpoint, so it is off unless you set it; `.env.example` lists the settings and
[ADR-057](docs/adrs/ADR-057-semantic-retrieval.md) says what is held back.

**Run**

```bash
npm run live
```

Artifacts land in `out/live/`; the full event log at `out/live/events.jsonl`.
The script also runs a smoke test of the produced CLI and prints a brain-call
summary (decide / produce / judge / repair counts).

**Starting a new project** — a commission with `greenfield: true` takes an empty
directory to a branch with a scaffolded, tested project
([commissions/README.md](commissions/README.md#starting-from-an-empty-directory),
[ADR-059](docs/adrs/ADR-059-first-commit-and-last-mile.md)).

A small tree like this typically issues 10–20 model calls. `corellia logs --cost`
prints what a run spent.

**Which models run** — a goal-type asks for a band (`low`, `mid`, or `high`), and
the catalog in `src/brains/model-catalog.ts` serves each call with the cheapest
model in that band that meets the call's needs (ADR-044, ADR-061). Pin a band
with `CORELLIA_MODEL_LOW`, `_MID`, or `_HIGH`; see `.env.example`.

---

## Using LlmBrain with any OpenAI-compatible provider

`LlmBrain` talks to any chat-completions endpoint. Supply a `baseUrl`, an
`apiKey`, and a `modelByTier` map:

```ts
import { LlmBrain } from './src/brains/llm.js';

// OpenAI
const brain = new LlmBrain({
  baseUrl: 'https://api.openai.com/v1',
  apiKey: process.env.OPENAI_API_KEY ?? '',
  modelByTier: {
    low:  'gpt-4o-mini',
    mid:  'gpt-4o',
    high: 'gpt-4o',
  },
});

// OpenRouter (access Anthropic, Mistral, Llama, etc. through one key)
// openRouterConfig() reads OPENROUTER_API_KEY and optional CORELLIA_MODEL_*
// overrides from process.env and returns a ready-to-use LlmBrainConfig.
import { openRouterConfig } from './src/brains/openrouter.js';
const brain = new LlmBrain(openRouterConfig());

// Local (Ollama, LM Studio, etc.)
const brain = new LlmBrain({
  baseUrl: 'http://localhost:11434/v1',
  apiKey: 'ollama',          // many local servers accept any value
  modelByTier: {
    low:  'llama3.2',
    mid:  'llama3.2',
    high: 'llama3.1:70b',
  },
});
```

Inject a `fetchImpl` to stub the network in tests:

```ts
const brain = new LlmBrain({ ..., fetchImpl: myStubFetch });
```

---

## Commissioning from the backlog

The factory works from its own issues. Hand it one by name:

```bash
npm run corellia -- commission <slug>                       # to a running daemon
npm run corellia -- commission <slug> --scope src/listener  # name what it may touch
npm run corellia -- commission <slug> --queue               # to the job queue, for a worker
npm run corellia -- commission <slug> --print               # show the commission, send nothing
```

`<slug>` is a file in `docs/issues/`. Its acceptance hint becomes the
commission's criteria. The issue must say what is wrong, how to tell it is fixed,
and which paths the work may touch (`scope: [src/listener]` in its frontmatter,
or `--scope`); one that does not is refused with everything it lacks. The daemon
takes the same request as `POST /intents` with
`{"issue": "<slug>", "scope": ["src/listener"]}`.

The command reads `FRONT_DOOR_TOKEN` and `CORELLIA_FRONT_DOOR_URL` (default
`http://127.0.0.1:8080`), or `DATABASE_URL` with `--queue`.

Delivery closes the loop in the same pull request: the issue is deleted, or
marked `partially-fixed` when some of the work blocked, and a record in
`docs/iterations/` states what the run did and spent, with a line in
`docs/log.md`.

---

## Operator console

A browser view of every job in the event log, live: the job ledger, each job's
goal tree as it fans out, its trace, and a per-goal inspector. A job's artifacts
page shows what it produced (files, acceptance results, pull requests, knowledge,
and lookups), and the goal types page shows how often each kind of goal works the
first time and what it costs. **Proposals** holds the work the factory would like to
do, for a person to accept or reject. **Pull requests** has those the factory opened:
which are ready for a person to merge, which are stuck and why, and which it is still
working on. **Orgs** has a page for each org with its model
keys, repos, spend caps, and billing, and **Factory** has what a factory admin sets.
The server behind it also sees the factory's own pull requests through review: failing
checks, comments, and conflicts become revisions
([ADR-066](docs/adrs/ADR-066-seeing-a-pull-request-through.md)).
Stack and boundaries:
[ADR-050](docs/adrs/ADR-050-operator-console-stack.md); control plane / worker
split: [ADR-051](docs/adrs/ADR-051-control-plane-worker-split.md); who may see and
do what: [ADR-052](docs/adrs/ADR-052-github-app-identity.md).

```bash
# Against a real log: DATABASE_URL (shared Postgres) or a local JSONL file
FRONT_DOOR_TOKEN=… DATABASE_URL=postgres://… npm run console:server   # API on :8090
npm run console:web                                                    # UI on :5173 (proxies /api)

# No model needed: synthetic concurrent jobs, and a pull request under review, written live to a JSONL log
npm run console:simulate -- out/console-dev/events.jsonl
FRONT_DOOR_TOKEN=dev CONSOLE_EVENTS_JSONL=out/console-dev/events.jsonl npm run console:server
```

`npm run console:build` builds the SPA into `console/web/dist`, which the
control plane then serves at `/`. The API document is at `/api/openapi.json`.

**Commissioning and the fleet** (ADR-051 Phase 2) need the shared Postgres.
Workers each run one whole job at a time from the queue; run as many as the
machine or the fleet has room for, and commission and answer from the console. A
queued job says why it is waiting and who can do something about it.
A job that belongs to an org runs on that org's model key and a GitHub token for
its one repo ([ADR-053](docs/adrs/ADR-053-per-job-credentials.md)), once the org's
admins have enabled the repo and settled the key
([ADR-054](docs/adrs/ADR-054-repo-registry-and-managed-clones.md)); any other job
runs on the worker's own environment.

```bash
export DATABASE_URL=postgres://…  FRONT_DOOR_TOKEN=…
npm run console:server                                   # control plane + queue
CORELLIA_WORKER_REPOS=acme/widgets npm run worker        # one per job slot, in this checkout
CORELLIA_WORKSPACE_ROOT=~/.corellia CORELLIA_WORKER_ORGS=acme npm run worker
                                                         # or: any registered repo of acme, cloned as needed
# No model: CORELLIA_ENGINE=simulated npm run worker     (sample trees; can park)
```

**Signing in with GitHub** (ADR-052). By default the console admits whoever holds
`FRONT_DOOR_TOKEN`. Set `CORELLIA_SECRET_KEY` and it can also create a GitHub App
for the factory: people then sign in with GitHub, see the jobs of the repos they
can read, and commission on the enabled ones they can push to. The token keeps
working for scripts. Setup is in [docs/deploy.md §10](docs/deploy.md). To try it on a
development machine, also set `CORELLIA_PUBLIC_URL` to the address in the browser's
bar: `http://localhost:5173` for the Vite server, `http://localhost:8090` for the
built console.

**Spend caps and billing** (ADR-063). An org's admins can cap what its jobs, and
each person's, spend in a calendar month. An org with no model key of its own can pay
to use the factory's, billed through Stripe at a markup you set, once the
`STRIPE_*` variables are on the console's host. Both are on the org's page; see
[docs/deploy.md §11](docs/deploy.md).

In containers, the `fleet` compose profile runs the same shape
(`docker compose --profile fleet up -d postgres control-plane worker`), and
`scripts/deploy.sh --fleet <tag>` deploys it to a host. See
[docs/deploy.md §9](docs/deploy.md).

---

## Deploy & operate

Run the factory as a container, locally or in the cloud.

```bash
npm run docker:build      # build the daemon image (compose.yaml)
npm run docker:up         # daemon + Postgres up (detached)
npm run docker:logs       # tail the daemon
npm run docker:down       # stop + remove (keeps the corellia-pgdata volume)
npm run docker:up:dev-db  # dev-only Postgres helper (port 54329)
```

These wrap the `-f compose.yaml` selection so the Compose-v2 file-shadowing rule
is never a footgun. Copy `.env.example` → `.env` and populate it first.

- **[docs/container.md](docs/container.md)** — the local build → up → smoke →
  down loop and the image internals.
- **[docs/deploy.md](docs/deploy.md)** — running remotely and unattended: CI →
  GHCR image delivery, one-command SSH deploy (`scripts/deploy.sh`), state
  placement + backup/restore, host secrets provisioning, restart/upgrade/rollback,
  and observability. Design and alternatives in
  [ADR-045](docs/adrs/ADR-045-factory-deployment-path.md).

---

## Deliberately deferred

These are real features — they appear in DESIGN.md — but are not part of this
walking skeleton:

- **Terraced scan** — the brownfield comprehension pass that builds the
  architecture artifact from an existing codebase before any intent runs.
- **Improvement loop** — routing blocker reports back through admission as
  root goals so the factory repairs its own friction.
- **Grant enforcement** — the runtime check that a goal's tool calls stay
  within the grants declared on its type definition.
- **Risk and authority gates** — the pre-fan-out classification that routes
  high-risk or high-authority goals through a human brief before children spawn.
