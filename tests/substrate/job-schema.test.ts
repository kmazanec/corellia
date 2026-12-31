/**
 * Upgrading a deployment that has run the queue since its first version: its
 * tables gain what is new, and the jobs in them go on. Requires a live Postgres
 * (DATABASE_URL); skipped without one.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';

import { PgEventStore } from '../../src/substrate/pg-event-store.js';
import { ensureJobSchema } from '../../src/substrate/job-schema.js';
import { jobFromRow, type JobRow } from '../../src/substrate/pg-job-rows.js';
import { PgWorkerLink } from '../../src/substrate/pg-worker-link.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];
const REPO = 'acme/widgets';

/** The tables as the queue's first version made them. */
const FIRST_VERSION = [
  `CREATE TABLE corellia_jobs (
     id text PRIMARY KEY, repo text NOT NULL, title text NOT NULL, input jsonb NOT NULL, state text NOT NULL,
     created_at bigint NOT NULL, updated_at bigint NOT NULL, worker_id text, affinity_worker_id text,
     lease_until bigint, attempts integer NOT NULL DEFAULT 0, brief jsonb, answer text, detail text
   )`,
  'CREATE INDEX corellia_jobs_claim ON corellia_jobs (repo, state, created_at)',
  `CREATE TABLE corellia_workers (
     id text PRIMARY KEY, repos text[] NOT NULL, host text NOT NULL,
     started_at bigint NOT NULL, last_seen_at bigint NOT NULL, current_job_id text
   )`,
  'CREATE TABLE corellia_events (id bigserial PRIMARY KEY, at bigint NOT NULL, goal_id text NOT NULL, type text NOT NULL, payload jsonb NOT NULL)',
];

describe.skipIf(!DB_URL)('the queue of a deployment from before orgs', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'upgrade'));
    for (const ddl of FIRST_VERSION) await pool.query(ddl);
    const job = (id: string, state: string, at: number, worker: string | null) =>
      pool.query(
        `INSERT INTO corellia_jobs (id, repo, title, input, state, created_at, updated_at, worker_id, attempts) VALUES ($1, $2, $1, $3, $4, $5, $5, $6, 1)`,
        [id, REPO, { id, title: id, spec: {}, scope: [`${id}/`], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 } }, state, at, worker],
      );
    await job('waiting', 'queued', 1, null);
    await job('finished', 'done', 0, 'w0');
    await pool.query(`INSERT INTO corellia_events (at, goal_id, type, payload) VALUES (0, 'finished', 'repair-applied', $1)`, [
      { type: 'repair-applied', at: 0, goalId: 'finished', prescriptions: ['x'] },
    ]);
    // Every process does this when it starts, and several may at once.
    await Promise.all([ensureJobSchema(pool), ensureJobSchema(pool)]);
  });
  afterAll(async () => {
    await drop();
  });

  it("keeps its jobs, as the operator's own", async () => {
    const { rows } = await pool.query<JobRow>('SELECT * FROM corellia_jobs ORDER BY id');
    expect(rows.map(jobFromRow)).toMatchObject([
      { id: 'finished', state: 'done', orgId: null, repoId: null, kind: 'product' },
      { id: 'waiting', state: 'queued', orgId: null, repoId: null, kind: 'product' },
    ]);
  });

  it('keeps its log', async () => {
    expect((await new PgEventStore(pool).list()).map((e) => e.goalId)).toEqual(['finished']);
  });

  it('gives its waiting job to a worker', async () => {
    const link = new PgWorkerLink(pool);
    await link.register({ id: 'w1', repos: [REPO], host: 'h' });
    expect((await link.claim('w1', [REPO]))?.job).toMatchObject({ id: 'waiting', state: 'running', attempts: 2 });
  });
});
