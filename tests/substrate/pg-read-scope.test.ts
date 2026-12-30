/** Requires a live Postgres (DATABASE_URL); the suite is skipped without one. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';

import type { FactoryEvent } from '../../src/contract/events.js';
import { ensureJobSchema } from '../../src/substrate/job-schema.js';
import { appendEvent, PgEventStore } from '../../src/substrate/pg-event-store.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];
const NAME = 'acme/app';

describe.skipIf(!DB_URL)('what a job reads of the shared log', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;
  let store: PgEventStore;

  beforeAll(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'scope'));
    await ensureJobSchema(pool);
    store = new PgEventStore(pool);
    // Repo 1 of org A had the name first. Repo 2 of the same org, repo 3 of another, and an operator's checkout had it too.
    await job('first', 'acme/renamed', '1', 'org-a');
    await job('second', NAME, '2', 'org-a');
    await job('transferred', NAME, '1', 'org-b');
    await job('operator', NAME, null, null);
    await job('elsewhere', 'acme/lib', '9', 'org-a');
  });
  afterAll(async () => {
    await drop();
  });

  /** Queue a job, and have it learn something about the repo as it was named then. */
  async function job(id: string, repo: string, repoId: string | null, orgId: string | null): Promise<void> {
    await pool.query(
      `INSERT INTO corellia_jobs (id, repo, repo_id, org_id, title, input, state, created_at, updated_at) VALUES ($1, $2, $3, $4, 't', '{}', 'done', 0, 0)`,
      [id, repo, repoId, orgId],
    );
    const context = { jobId: id, workerId: 'w1' };
    await appendEvent(pool, { type: 'resumed', at: 1, goalId: id, answer: 'a' }, context);
    await appendEvent(pool, learned(id, id === 'elsewhere' ? repo : NAME), context);
  }
  const learned = (id: string, namespace: string): FactoryEvent => ({
    type: 'memory-written',
    at: 1,
    goalId: id,
    pointer: { id: `m-${id}`, content: 'c', layer: 'project', namespace, provenance: 'provisional' },
  });
  const seen = async (repo: string, repoId: string | null, orgId: string | null): Promise<string[]> => {
    store.scopeReads({ repo, repoId, orgId, unstamped: false });
    return [...new Set((await store.list()).map((e) => e.goalId))];
  };

  it('is the work of its own org on its own repo, whatever the repo is called, and never that of another with its name', async () => {
    expect(await seen('acme/renamed', '1', 'org-a')).toEqual(['first']);
    expect(await seen(NAME, '2', 'org-a')).toEqual(['second']);
    expect(await seen(NAME, '1', 'org-b')).toEqual(['transferred']);
    expect(await seen(NAME, null, null)).toEqual(['operator']);
    expect(await seen(NAME, '4', 'org-a')).toEqual([]);
  });

  it('takes in what was settled about the repo outside any job, unless another repo\'s job wrote under that name', async () => {
    await appendEvent(pool, learned('merged', 'Acme/Lib'));
    await appendEvent(pool, learned('mixed', NAME));
    expect(await seen('acme/lib', '9', 'org-a')).toEqual(['elsewhere', 'merged']);
    expect(await seen('acme/lib', '10', 'org-a')).toEqual([]);
    expect(await seen('acme/lib', '9', 'org-b')).toEqual([]);
    expect(await seen(NAME, '2', 'org-a')).toEqual(['second']);
    expect(await seen(NAME, null, null)).toEqual(['operator']);
  });
});
