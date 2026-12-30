/**
 * Integration tests for PgEventStore.
 *
 * Requires a live Postgres instance. Set DATABASE_URL to run:
 *   DATABASE_URL=postgres://postgres:corellia@localhost:54329/postgres npx vitest run tests/substrate
 *
 * Without DATABASE_URL the entire suite is skipped, keeping CI green for
 * contributors without a local database.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import pg from 'pg';
import { appendEvent, PgEventStore } from '../../src/substrate/pg-event-store.js';
import type { FactoryEvent } from '../../src/contract/events.js';

const { Pool } = pg;

const DB_URL = process.env['DATABASE_URL'];
const skip = !DB_URL;

// A minimal valid FactoryEvent for payload-fidelity checks.
const SAMPLE_EVENT: FactoryEvent = {
  type: 'goal-received',
  at: 1_700_000_000_000,
  goalId: 'goal-abc',
  goal: {
    id: 'goal-abc',
    type: 'write-code',
    parentId: null,
    title: 'Write a greeting',
    spec: { language: 'ts' },
    intent: 'production',
    scope: ['src/'],
    budget: { attempts: 3, tokens: 8000, toolCalls: 20, wallClockMs: 60_000 },
    memories: [],
  },
};

// --------------------------------------------------------------------------
// PgEventStore
// --------------------------------------------------------------------------
describe.skipIf(skip)('PgEventStore (integration)', () => {
  let pool: pg.Pool;
  let store: PgEventStore;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DB_URL });
    store = new PgEventStore(pool);
    await store.ensureSchema();
    // Start each test suite with a clean slate.
    await pool.query('TRUNCATE corellia_events RESTART IDENTITY');
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE corellia_events RESTART IDENTITY');
  });

  it('schema creation is idempotent — ensureSchema can be called twice', async () => {
    await store.ensureSchema();
    // No error means the IF NOT EXISTS guards held.
  });

  it('records an event with the transaction it was appended in, or not at all', async () => {
    const client = await pool.connect();
    try {
      for (const end of ['ROLLBACK', 'COMMIT']) {
        await client.query('BEGIN');
        await appendEvent(client, SAMPLE_EVENT);
        expect(await store.list()).toEqual([]);
        await client.query(end);
      }
    } finally {
      client.release();
    }
    expect(await store.list()).toEqual([SAMPLE_EVENT]);
  });

  it('stamps the job and worker context on appends, and clears it', async () => {
    store.setContext({ jobId: 'job-9', workerId: 'w-1' });
    await store.append(SAMPLE_EVENT);
    store.setContext(null);
    await store.append(SAMPLE_EVENT);
    const { rows } = await pool.query('SELECT job_id, worker_id FROM corellia_events ORDER BY id');
    expect(rows).toEqual([
      { job_id: 'job-9', worker_id: 'w-1' },
      { job_id: null, worker_id: null },
    ]);
  });

  it('notifies corellia_events with the new row id and job on every append', async () => {
    const listener = await pool.connect();
    try {
      const got = new Promise<string>((resolve) => listener.on('notification', (n) => resolve(n.payload ?? '')));
      await listener.query('LISTEN corellia_events');
      store.setContext({ jobId: 'job-n', workerId: 'w-1' });
      await store.append(SAMPLE_EVENT);
      store.setContext(null);
      expect(JSON.parse(await got)).toEqual({ id: 1, job: 'job-n' });
    } finally {
      await listener.query('UNLISTEN corellia_events');
      listener.release();
    }
  });

  it('list returns empty array on a fresh log', async () => {
    expect(await store.list()).toEqual([]);
  });

  it('appends and lists an event in insertion order', async () => {
    await store.append(SAMPLE_EVENT);
    const events = await store.list();
    expect(events).toHaveLength(1);
  });

  it('preserves full FactoryEvent payload fidelity', async () => {
    await store.append(SAMPLE_EVENT);
    const [stored] = await store.list();
    expect(stored).toEqual(SAMPLE_EVENT);
  });

  it('keeps an event whose text Postgres would refuse', async () => {
    const report = { artifact: { kind: 'text', text: 'GIF89a\0\0 \ud83d' }, proof: [], lessons: [], blockers: [], findings: [] };
    await store.append({ type: 'emitted', at: 1, goalId: 'binary', report } as unknown as FactoryEvent);
    expect(await store.list({ goalId: 'binary' })).toMatchObject([{ report: { artifact: { text: 'GIF89a\ufffd\ufffd \ufffd' } } }]);
  });

  it('multiple events come back in append order', async () => {
    const e1: FactoryEvent = { ...SAMPLE_EVENT, goalId: 'g1', at: 1000 };
    const e2: FactoryEvent = {
      type: 'emitted',
      at: 2000,
      goalId: 'g2',
      report: {
        artifact: null,
        proof: [],
        lessons: [],
        memoriesUsed: [],
        blockers: [],
        findings: [],
        learned: 'Nothing new.',
      },
    };
    await store.append(e1);
    await store.append(e2);
    const events = await store.list();
    expect(events).toHaveLength(2);
    expect(events[0]!.goalId).toBe('g1');
    expect(events[1]!.goalId).toBe('g2');
  });

  it('filters by goalId', async () => {
    const e1: FactoryEvent = { ...SAMPLE_EVENT, goalId: 'filter-a', at: 100 };
    const e2: FactoryEvent = { ...SAMPLE_EVENT, goalId: 'filter-b', at: 200 };
    await store.append(e1);
    await store.append(e2);
    const result = await store.list({ goalId: 'filter-a' });
    expect(result).toHaveLength(1);
    expect(result[0]!.goalId).toBe('filter-a');
  });

  it('filters by type', async () => {
    const e1: FactoryEvent = {
      type: 'goal-received',
      at: 100,
      goalId: 'g-type-test',
      goal: SAMPLE_EVENT.goal,
    } satisfies FactoryEvent;
    const e2: FactoryEvent = {
      type: 'budget-exhausted',
      at: 200,
      goalId: 'g-type-test',
      dimension: 'tokens',
    };
    await store.append(e1);
    await store.append(e2);
    const result = await store.list({ type: 'budget-exhausted' });
    expect(result).toHaveLength(1);
    expect(result[0]!.type).toBe('budget-exhausted');
  });

  it('filters by both goalId and type', async () => {
    const e1: FactoryEvent = { ...SAMPLE_EVENT, goalId: 'combo-a', at: 1 };
    const e2: FactoryEvent = { ...SAMPLE_EVENT, goalId: 'combo-b', at: 2 };
    await store.append(e1);
    await store.append(e2);
    const result = await store.list({ goalId: 'combo-a', type: 'goal-received' });
    expect(result).toHaveLength(1);
    expect(result[0]!.goalId).toBe('combo-a');
  });
});
