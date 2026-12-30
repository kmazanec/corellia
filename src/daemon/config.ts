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
import type { DeclaredScripts } from '../library/script-runner.js';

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
 * v1 is JSONL-only: even under DATABASE_URL (the per-project Pg path), the shared
 * store falls back to the JSONL default so the compounding still works. A shared
 * Pg table is a clean follow-on behind this same seam. Sinks are NOT fanned out
 * here — the shared store carries only memory writes, and the per-project store
 * already owns the observability fan-out for a run.
 */
export function buildSharedStore(): StoreHandle {
  const path = process.env['CORELLIA_SHARED_LOG'] ?? defaultSharedLogPath();
  const jsonl = new JsonlEventStore(path);
  return { store: jsonl, close: () => Promise.resolve() };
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

// ── Standing envelope (F-63 seam) ─────────────────────────────────────────

/**
 * Build the standing envelope from the environment if both vars are present.
 *
 * STANDING_BUDGET_JSON — JSON-encoded Budget
 * STANDING_SPEND_CEILING_USD — number (dollars): the window's total USD allowance
 * STANDING_PER_TREE_CEILING_USD — number (dollars), optional: the dollar ceiling
 *   one improvement tree runs under and the headroom the admission gate reserves
 *   before admitting one. Absent → no reserve (admit while any dollars remain).
 *
 * F-63 owns the admission-gate semantics (ADR-027); the daemon carries the
 * envelope on its config surface and logs it at startup.
 *
 * F-67 seam: import buildStandingEnvelope() here to read the same value
 * without launching the daemon.
 */
export function buildStandingEnvelope(): StandingEnvelope | undefined {
  const budgetJson = process.env['STANDING_BUDGET_JSON'];
  const ceilingStr = process.env['STANDING_SPEND_CEILING_USD'];
  if (!budgetJson || !ceilingStr) return undefined;
  try {
    const budget = JSON.parse(budgetJson) as StandingEnvelope['budget'];
    const spendCeilingUsd = parseFloat(ceilingStr);
    const perTreeStr = process.env['STANDING_PER_TREE_CEILING_USD'];
    const perTreeCeilingUsd =
      perTreeStr !== undefined && perTreeStr !== '' ? parseFloat(perTreeStr) : undefined;
    return {
      budget,
      spendCeilingUsd,
      ...(perTreeCeilingUsd !== undefined && Number.isFinite(perTreeCeilingUsd)
        ? { perTreeCeilingUsd }
        : {}),
    };
  } catch {
    console.warn('[config] STANDING_BUDGET_JSON is not valid JSON — standing envelope disabled');
    return undefined;
  }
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
