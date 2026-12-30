/**
 * Daemon configuration helpers: substrate selection and standing envelope.
 *
 * Extracted from daemon.ts so that tests and F-67 can import buildStore()
 * without triggering the daemon's startup side-effects (token guard,
 * process.exit, server bind, etc.).
 *
 * Substrate selection (AC 7, ADR-026):
 *   DATABASE_URL set → PgEventStore
 *   else             → JsonlEventStore at CORELLIA_EVENTS_PATH, or a
 *                      per-target-repo default (out/<repo-basename>/events.jsonl)
 *                      when that env is unset. See defaultEventsPath().
 */

import { basename, join } from 'node:path';
import { JsonlEventStore } from '../eventlog/jsonl-store.js';
import { PgEventStore } from '../substrate/pg-event-store.js';
import { PgPatternStore } from '../substrate/pg-pattern-store.js';
import { InMemoryPatternStore } from '../substrate/memory-pattern-store.js';
import { SinkFanoutStore } from '../eventlog/sink-fanout-store.js';
import { StdoutSink } from '../eventlog/stdout-sink.js';
import { OtlpSink } from '../eventlog/otlp-sink.js';
import { LangSmithSink } from '../eventlog/langsmith-sink.js';
import { NotificationSink } from '../eventlog/notification-sink.js';
import { projectPatternMemos } from '../eventlog/projections.js';
import type { EventSink, EventStore } from '../contract/events.js';
import type { PatternStore } from '../contract/pattern.js';
import type { StandingEnvelope } from '../contract/brief.js';
import { parseDeclaredScripts } from '../library/declared-scripts.js';
import { externalNeedsProblem } from '../library/external-needs.js';
import type { ExternalConfig } from '../engine/external/world.js';
import type { DeclaredScripts } from '../library/script-runner.js';
import { isValidBudget } from './budget-input.js';

// ── Substrate ──────────────────────────────────────────────────────────────

export interface StoreHandle {
  store: EventStore;
  /** Drain the export sinks, then close the underlying connection (none for JSONL). */
  close: () => Promise<void>;
  /** The Postgres store under any sinks, when DATABASE_URL selected it: schema and job stamping (ADR-051). */
  pg?: PgEventStore;
}

export interface BuildStoreOptions {
  /**
   * The repo the factory is operating on. When present (and CORELLIA_EVENTS_PATH
   * is unset), the default JSONL log path is namespaced per-repo so concurrent
   * runs against different target repos do not clobber each other's log. When
   * absent, falls back to CORELLIA_REPO_ROOT, then to the flat legacy default.
   */
  targetRepoRoot?: string;
}

/**
 * Build the event store from the current environment.
 *
 * This function is a pure factory — it reads env vars but has no side
 * effects beyond constructing the store. Safe to call from tests.
 *
 * F-67 seam: import buildStore() here instead of from daemon.ts.
 */
export function buildStore(opts: BuildStoreOptions = {}): StoreHandle {
  const sinks = buildSinks();

  const dbUrl = process.env['DATABASE_URL'];
  if (dbUrl) {
    const pg = new PgEventStore(dbUrl);
    return { ...withSinks(pg, sinks, () => pg.close()), pg };
  }

  const eventsPath = process.env['CORELLIA_EVENTS_PATH'] ?? defaultEventsPath(opts.targetRepoRoot);
  return withSinks(new JsonlEventStore(eventsPath), sinks, () => Promise.resolve());
}

/**
 * Open the log a CLI command works on: the JSONL file it was given, else the
 * store the daemon and its workers write ({@link buildStore}).
 */
export function openEventLog(path?: string): StoreHandle {
  if (path === undefined) return buildStore();
  return { store: new JsonlEventStore(path), close: () => Promise.resolve() };
}

// ── Pattern store (the split-memo flywheel) ────────────────────────────────

export interface PatternStoreHandle {
  patterns: PatternStore;
  /** Close the underlying connection (no-op for the in-memory store). */
  close: () => Promise<void>;
}

/**
 * Build the split-memo pattern store from the current environment, matching the
 * event store's substrate so the daemon and the `corellia trust`/`patterns` CLI
 * converge on the same durable state:
 *
 *   DATABASE_URL set → PgPatternStore (one shared table; survives restarts and
 *                      is visible across processes — the CLI and the daemon read
 *                      and write the same rows).
 *   else             → an in-memory store rehydrated from the JSONL event log via
 *                      projectPatternMemos. The durable record is the log itself:
 *                      the CLI appends the signoff event to the shared log, and a
 *                      restarted daemon rebuilds its memory from that log. Within
 *                      one process, live record/promote calls keep it warm.
 *
 * Wiring this is what makes the flywheel real in production: without a pattern
 * store the engine's consult/record/short-circuit paths all no-op (patterns is
 * undefined), so every matching subtree pays full fresh-derivation cost forever.
 */
export async function buildPatternStore(store: EventStore): Promise<PatternStoreHandle> {
  const dbUrl = process.env['DATABASE_URL'];
  if (dbUrl) {
    const pg = new PgPatternStore(dbUrl);
    await pg.ensureSchema();
    return { patterns: pg, close: () => pg.close() };
  }

  const memos = projectPatternMemos(await store.list());
  return {
    patterns: InMemoryPatternStore.fromMemos(memos),
    close: () => Promise.resolve(),
  };
}

/**
 * Register the optional export sinks from the environment, each behind its own
 * guard (docs/observability.md): the ndjson debug sink (CORELLIA_SINK_STDOUT), the
 * two trace adapters, OTLP/HTTP JSON (CORELLIA_OTLP_ENDPOINT) and LangSmith
 * (LANGSMITH_API_KEY), and the notification sink (CORELLIA_NOTIFY_WEBHOOK), which
 * pushes the small curated set of human-facing moments to a webhook.
 */
export function buildSinks(): EventSink[] {
  const sinks: EventSink[] = [];
  if (isEnabled(process.env['CORELLIA_SINK_STDOUT'])) {
    sinks.push(new StdoutSink());
  }
  const otlp = buildOtlpSink();
  if (otlp !== undefined) {
    sinks.push(otlp);
  }
  const langsmith = buildLangSmithSink();
  if (langsmith !== undefined) {
    sinks.push(langsmith);
  }
  const notify = buildNotificationSink();
  if (notify !== undefined) {
    sinks.push(notify);
  }
  return sinks;
}

/**
 * Build the OTLP trace sink when CORELLIA_OTLP_ENDPOINT is set. CORELLIA_OTLP_HEADERS
 * (a JSON object) carries auth — e.g. Honeycomb's `x-honeycomb-team` or Grafana
 * Cloud's `Authorization: Basic …`. A malformed headers value disables auth (with a
 * warning) rather than the whole sink, so a typo does not silently drop tracing.
 */
function buildOtlpSink(): OtlpSink | undefined {
  const endpoint = process.env['CORELLIA_OTLP_ENDPOINT'];
  if (endpoint === undefined || endpoint.length === 0) return undefined;

  const headers = parseJsonHeaders(process.env['CORELLIA_OTLP_HEADERS'], 'CORELLIA_OTLP_HEADERS');
  return new OtlpSink({ endpoint, ...(headers !== undefined ? { headers } : {}) });
}

/**
 * Build the LangSmith sink when LANGSMITH_API_KEY is set. The variables are the
 * ones LangSmith's own SDKs read, so an environment already set up for LangSmith
 * works unchanged: LANGSMITH_ENDPOINT for another region or a self-hosted install,
 * LANGSMITH_PROJECT to file runs under a project, LANGSMITH_WORKSPACE_ID when the
 * key belongs to several workspaces.
 */
function buildLangSmithSink(): LangSmithSink | undefined {
  const apiKey = nonBlank(process.env['LANGSMITH_API_KEY']);
  if (apiKey === undefined) return undefined;

  const endpoint = nonBlank(process.env['LANGSMITH_ENDPOINT']);
  const project = nonBlank(process.env['LANGSMITH_PROJECT']);
  const workspaceId = nonBlank(process.env['LANGSMITH_WORKSPACE_ID']);
  return new LangSmithSink({
    apiKey,
    ...(endpoint !== undefined ? { endpoint } : {}),
    ...(project !== undefined ? { project } : {}),
    ...(workspaceId !== undefined ? { workspaceId } : {}),
  });
}

/**
 * Build the notification webhook sink when CORELLIA_NOTIFY_WEBHOOK is set.
 * CORELLIA_NOTIFY_HEADERS (a JSON object) carries auth for the webhook — a
 * Slack/Discord token, a shared secret — mirroring the OTLP headers pattern. A
 * malformed headers value disables auth (with a warning) rather than the whole
 * sink, so a typo does not silently drop notifications.
 */
function buildNotificationSink(): NotificationSink | undefined {
  const webhookUrl = process.env['CORELLIA_NOTIFY_WEBHOOK'];
  if (webhookUrl === undefined || webhookUrl.length === 0) return undefined;

  const headers = parseJsonHeaders(process.env['CORELLIA_NOTIFY_HEADERS'], 'CORELLIA_NOTIFY_HEADERS');
  return new NotificationSink({ webhookUrl, ...(headers !== undefined ? { headers } : {}) });
}

/**
 * Parse a `{ header: value }` JSON object from an env var into a headers map,
 * keeping only string values. A malformed value warns and disables the headers
 * (the sink still registers) rather than dropping the whole sink on a typo.
 */
function parseJsonHeaders(raw: string | undefined, envName: string): Record<string, string> | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not a JSON object');
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') headers[key] = value;
    }
    return headers;
  } catch {
    console.warn(`[config] ${envName} is not a JSON object of strings — auth headers disabled`);
    return undefined;
  }
}

/**
 * Wrap the inner store in the fan-out when at least one sink is registered.
 * Closing drains the sinks first: the trace adapters export in batches, and the
 * last batch of a run would otherwise leave with the process.
 */
function withSinks(inner: EventStore, sinks: readonly EventSink[], closeInner: () => Promise<void>): StoreHandle {
  if (sinks.length === 0) return { store: inner, close: closeInner };
  const store = new SinkFanoutStore(inner, sinks);
  return {
    store,
    close: async () => {
      await store.flush();
      await closeInner();
    },
  };
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function isEnabled(value: string | undefined): boolean {
  return value === '1' || value === 'true';
}

/**
 * Whether a deployed engine learns what it does not know about a repo before it
 * splits work on it (ADR-065): yes, unless CORELLIA_KNOWLEDGE says `off`.
 */
export function learnsRepoFirst(env: Readonly<NodeJS.ProcessEnv> = process.env): boolean {
  return !['off', '0', 'false', 'no'].includes(env['CORELLIA_KNOWLEDGE']?.trim().toLowerCase() ?? '');
}

/**
 * The default JSONL event-log path when CORELLIA_EVENTS_PATH is unset.
 *
 * Per target repo: `out/<sanitized-basename>/events.jsonl`, so runs against
 * different target repos write to distinct logs and never clobber each other.
 * When no target repo is discernible, keep the flat legacy default
 * (`<cwd>/out/events.jsonl`).
 */
export function defaultEventsPath(targetRepoRoot?: string): string {
  const repoRoot = targetRepoRoot ?? process.env['CORELLIA_REPO_ROOT'];
  if (repoRoot === undefined || repoRoot.length === 0) {
    return join(process.cwd(), 'out', 'events.jsonl');
  }
  return join(process.cwd(), 'out', sanitizeRepoSegment(repoRoot), 'events.jsonl');
}

/**
 * Reduce a repo path to a single filesystem-safe path segment (its basename with
 * non-alphanumeric runs collapsed to `-`). Empty or root-only paths fall back to
 * `repo` so a valid segment is always produced.
 */
function sanitizeRepoSegment(repoRoot: string): string {
  const name = basename(repoRoot.replace(/[/\\]+$/, ''));
  const sanitized = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return sanitized.length > 0 ? sanitized : 'repo';
}

// ── Shared type/global memory store (ADR-049) ───────────────────────────────

/**
 * Build the SHARED event store — the home of the compounding type/global memory
 * layers (ADR-049), which must outlive any one project's log. Distinct from
 * {@link buildStore}: its default path is NOT keyed per-target-repo but is a
 * single shared sibling of the per-project logs, so a lesson promoted with
 * type/global generality in one project is retrievable in the next.
 *
 * A pure factory over the environment, exactly like {@link buildStore}:
 *   CORELLIA_SHARED_LOG set → JsonlEventStore at that path.
 *   else                    → JsonlEventStore at defaultSharedLogPath().
 *
 * Sinks are NOT fanned out here — the shared store carries only memory writes,
 * and the per-project store already owns the observability fan-out for a run.
 */
export function buildSharedStore(env: NodeJS.ProcessEnv = process.env): StoreHandle {
  const path = env['CORELLIA_SHARED_LOG'] ?? defaultSharedLogPath();
  const jsonl = new JsonlEventStore(path);
  return { store: jsonl, close: () => Promise.resolve() };
}

/**
 * The store the type and global layers live in beside `project`. On Postgres it is
 * the same database (ADR-060): every worker already shares it, and a file on one
 * worker's disk would hide its lessons from the rest. CORELLIA_SHARED_LOG, when
 * set, still names a separate log.
 */
export function sharedStoreBeside(project: EventStore, env: NodeJS.ProcessEnv = process.env): EventStore {
  const onPostgres = Boolean(env['DATABASE_URL']) && !env['CORELLIA_SHARED_LOG'];
  return onPostgres ? project : buildSharedStore(env).store;
}

/**
 * The default shared memory-log path when CORELLIA_SHARED_LOG is unset:
 * `<cwd>/out/_shared/memory.jsonl`. The `_shared` segment cannot collide with a
 * sanitized repo basename (which never contains an underscore — see
 * {@link sanitizeRepoSegment}), so it sits safely beside the per-project logs.
 */
export function defaultSharedLogPath(): string {
  return join(process.cwd(), 'out', '_shared', 'memory.jsonl');
}

// ── Standing envelope ───────────────────────────────────────────────────────

/**
 * Build the standing envelope from the environment if both vars are present.
 *
 * STANDING_BUDGET_JSON — JSON-encoded Budget
 * STANDING_SPEND_CEILING_USD — number (dollars): the window's total USD allowance
 * STANDING_PER_TREE_CEILING_USD — number (dollars), optional: the dollar ceiling
 *   one improvement tree runs under and the headroom the admission gate reserves
 *   before admitting one. Absent → no reserve (admit while any dollars remain).
 *
 * The single daemon's listener admits improvement work against it (ADR-027);
 * a queue worker publishes it to the queue, which does the admitting (ADR-056).
 * A value that is not usable disables the envelope: nothing is spent on terms
 * the operator did not state.
 */
export function buildStandingEnvelope(): StandingEnvelope | undefined {
  const budgetJson = process.env['STANDING_BUDGET_JSON'];
  const ceilingStr = process.env['STANDING_SPEND_CEILING_USD'];
  if (!budgetJson || !ceilingStr) return undefined;
  const spendCeilingUsd = Number(ceilingStr);
  if (!Number.isFinite(spendCeilingUsd)) {
    console.warn('[config] STANDING_SPEND_CEILING_USD is not a number — standing envelope disabled');
    return undefined;
  }
  let budget: unknown;
  try {
    budget = JSON.parse(budgetJson);
  } catch {
    console.warn('[config] STANDING_BUDGET_JSON is not valid JSON — standing envelope disabled');
    return undefined;
  }
  if (!isValidBudget(budget)) {
    console.warn('[config] STANDING_BUDGET_JSON needs numeric attempts, tokens, toolCalls, and wallClockMs — standing envelope disabled');
    return undefined;
  }
  const perTreeCeilingUsd = positiveNumber('STANDING_PER_TREE_CEILING_USD');
  return { budget, spendCeilingUsd, ...(perTreeCeilingUsd !== undefined ? { perTreeCeilingUsd } : {}) };
}

const DAY_MS = 86_400_000;

/**
 * How long one window of the queue's standing envelope lasts, from
 * STANDING_PERIOD_DAYS. Null when unset: one window that never resets.
 */
export function buildStandingPeriodMs(): number | null {
  const days = positiveNumber('STANDING_PERIOD_DAYS');
  return days === undefined ? null : Math.round(days * DAY_MS);
}

/** A positive number from the environment. Anything else set there is warned about and ignored. */
function positiveNumber(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const value = Number(raw);
  if (Number.isFinite(value) && value > 0) return value;
  console.warn(`[config] ${name} is not a positive number — ignored`);
  return undefined;
}

// ── Default declared scripts ─────────────────────────────────────────────────

/**
 * The daemon's default declared scripts (ADR-016), read from
 * CORELLIA_DECLARED_SCRIPTS — a JSON object of name → entry point, e.g.
 * `{"test":"npm-script:test","typecheck":"npm-script:typecheck"}`. Every tree
 * the daemon runs may cite these in `{ script }` criteria; a commission's own
 * `declaredScripts` layer over them for its tree. Unset → no defaults, so a
 * tree can check behavior only through scripts its commission declares.
 *
 * @throws When the value is malformed JSON or declares an invalid entry, so a
 *   bad operator config is refused before any tree runs.
 */
export function buildDeclaredScripts(): DeclaredScripts {
  return parseDeclaredScripts(process.env['CORELLIA_DECLARED_SCRIPTS'], 'CORELLIA_DECLARED_SCRIPTS');
}

// ── Reaching outside the repo (ADR-058) ──────────────────────────────────────

/**
 * What the operator allows every run to reach, from the environment:
 *
 * CORELLIA_ASSET_HOSTS — comma-separated hosts `fetch_resource` may download
 *   from, on top of those a commission names. Unset → only a commission's own.
 * CORELLIA_FACT_FRESH_DAYS — days a recorded external fact is relied on before
 *   its source is read again. Unset → 30.
 *
 * @throws When either is malformed, so a bad operator config is refused before
 *   any tree runs.
 */
export function buildExternalAccess(
  env: NodeJS.ProcessEnv = process.env,
): Pick<ExternalConfig, 'operatorHosts' | 'factFreshMs'> {
  const operatorHosts = (env['CORELLIA_ASSET_HOSTS'] ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  const problem = externalNeedsProblem({ hosts: operatorHosts });
  if (problem !== null) throw new Error(`CORELLIA_ASSET_HOSTS: ${problem}`);

  const days = env['CORELLIA_FACT_FRESH_DAYS'];
  if (days === undefined || days === '') return { operatorHosts };
  if (!(Number(days) >= 0)) throw new Error('CORELLIA_FACT_FRESH_DAYS must be a number of days');
  return { operatorHosts, factFreshMs: Number(days) * 24 * 60 * 60 * 1000 };
}
