/**
 * PostgreSQL-backed append-only event store.
 *
 * One row per event. The `id` bigserial is the global ordering key; `at`,
 * `goal_id`, and `type` are promoted to real columns so queries with those
 * filters never touch the JSONB payload. Everything else travels as `payload`.
 *
 * Construct with a connection string (a Pool is created internally) or pass an
 * already-configured Pool directly — useful for connection-pooler setups where
 * the caller controls pool sizing.
 *
 * One log holds every repo's runs, while the engine reads it for what this repo
 * has taught it. A worker therefore narrows the store's reads to one repo's jobs
 * while it runs one ({@link PgEventStore.scopeReads}, ADR-064).
 *
 * Two additions serve the control plane (ADR-051):
 * - `job_id` / `worker_id` columns, stamped from the store's {@link EventContext}.
 *   A worker runs one job at a time, so it sets the context when it takes a job
 *   and clears it when the job leaves. Unstamped rows (the single-process
 *   daemon, the CLIs) keep them null; the control plane derives their job from
 *   the goal tree instead.
 * - Every append notifies `corellia_events` with `{id, job}`, so listening
 *   control planes pick new events up without polling.
 */

import type pg from 'pg';
import type { EventStore, FactoryEvent } from '../contract/events.js';
import { parseFactoryEvent } from '../contract/event-parser.js';
import { applySchema } from './apply-schema.js';
import { openPool } from './pg-pool.js';
import { PROPOSAL_LOG_DDL } from './pg-proposal-log.js';
import { PULL_REQUEST_LOG_DDL } from './pg-pull-requests.js';
import { withinScope, type ReadScope } from './pg-read-scope.js';
import { pgJson, pgText } from './pg-text.js';

const EVENTS_DDL = [
  `CREATE TABLE IF NOT EXISTS corellia_events (
     id       bigserial  PRIMARY KEY,
     at       bigint     NOT NULL,
     goal_id  text       NOT NULL,
     type     text       NOT NULL,
     payload  jsonb      NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS corellia_events_goal_id ON corellia_events (goal_id)`,
  `CREATE INDEX IF NOT EXISTS corellia_events_type ON corellia_events (type)`,
  `ALTER TABLE corellia_events
     ADD COLUMN IF NOT EXISTS job_id    text,
     ADD COLUMN IF NOT EXISTS worker_id text`,
  `CREATE INDEX IF NOT EXISTS corellia_events_job_id ON corellia_events (job_id)`,
  ...PROPOSAL_LOG_DDL,
  ...PULL_REQUEST_LOG_DDL,
];

/** Create the log's table and its indexes. Idempotent; every process may run it at start, at the same time. */
export function ensureEventSchema(pool: pg.Pool): Promise<void> {
  return applySchema(pool, EVENTS_DDL);
}

/** Which job, on which worker, the events being appended belong to. The control plane files events under a job from no worker. */
export interface EventContext {
  jobId: string;
  workerId: string | null;
}

/**
 * Append one event on `c`. Given a client inside a transaction, the event is
 * recorded, and listeners are told of it, only if the transaction commits.
 */
export async function appendEvent(c: pg.Pool | pg.ClientBase, e: FactoryEvent, context: EventContext | null = null): Promise<void> {
  await c.query(
    `WITH ins AS (
       INSERT INTO corellia_events (at, goal_id, type, payload, job_id, worker_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, job_id
     )
     SELECT pg_notify('corellia_events', json_build_object('id', id, 'job', job_id)::text) FROM ins`,
    [e.at, pgText(e.goalId), e.type, pgJson(e), context?.jobId ?? null, context?.workerId ?? null],
  );
}

export class PgEventStore implements EventStore {
  readonly #pool: pg.Pool;
  readonly #ownsPool: boolean;
  #context: EventContext | null = null;
  #readScope: ReadScope | null = null;

  constructor(connectionStringOrPool: string | pg.Pool) {
    if (typeof connectionStringOrPool === 'string') {
      this.#pool = openPool(connectionStringOrPool);
      this.#ownsPool = true;
    } else {
      this.#pool = connectionStringOrPool;
      this.#ownsPool = false;
    }
  }

  /** Create the events table. Call once at startup before the first append. */
  ensureSchema(): Promise<void> {
    return ensureEventSchema(this.#pool);
  }

  /** Stamp subsequent appends with `context`, or stop stamping with null. */
  setContext(context: EventContext | null): void {
    this.#context = context;
  }

  /** Narrow every read to `scope`, or widen them to the whole log again with null. Reads by repo need the queue's tables. */
  scopeReads(scope: ReadScope | null): void {
    this.#readScope = scope;
  }

  append(e: FactoryEvent): Promise<void> {
    return appendEvent(this.#pool, e, this.#context);
  }

  async list(filter?: {
    goalId?: string;
    type?: FactoryEvent['type'];
  }): Promise<FactoryEvent[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter?.goalId !== undefined) {
      params.push(filter.goalId);
      conditions.push(`goal_id = $${params.length}`);
    }

    if (filter?.type !== undefined) {
      params.push(filter.type);
      conditions.push(`type = $${params.length}`);
    }

    if (this.#readScope !== null) {
      conditions.push(withinScope(this.#readScope, (value) => `$${params.push(value)}`));
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const sql = `SELECT payload FROM corellia_events ${where} ORDER BY id`;

    const result = await this.#pool.query<{ payload: unknown }>(sql, params);
    const events: FactoryEvent[] = [];
    for (const row of result.rows) {
      const event = parseFactoryEvent(row.payload);
      if (event !== null) events.push(event);
    }
    return events;
  }

  /** End the pool. No-op when the pool was supplied externally. */
  async close(): Promise<void> {
    if (this.#ownsPool) {
      await this.#pool.end();
    }
  }
}
