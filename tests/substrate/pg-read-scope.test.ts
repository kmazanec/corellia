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
    await job('elsewhere', 'acme/lib', '9', 'org-a', 'acme/lib');
  });
  afterAll(async () => {
    await drop();
  });

  /** Queue a job, and have it learn something about the repo as it was named then. An improvement job is given a spec, which says which job it answers. */
  async function job(id: string, repo: string, repoId: string | null, orgId: string | null, about = NAME, improving?: object): Promise<void> {
    await pool.query(
      `INSERT INTO corellia_jobs (id, repo, repo_id, org_id, kind, title, input, state, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, 't', $6, 'done', 0, 0)`,
      [id, repo, repoId, orgId, improving === undefined ? 'product' : 'improvement', { spec: improving ?? {} }],
    );
    const context = { jobId: id, workerId: 'w1' };
    await appendEvent(pool, { type: 'resumed', at: 1, goalId: id, answer: 'a' }, context);
    await appendEvent(pool, learned(id, about), context);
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

  describe('of what an improvement job on the factory\'s repo learned', () => {
    const [FACTORY, FIXED] = ['acme/factory', 'acme/fixed'];

    beforeAll(async () => {
      await job('broken', FIXED, '50', 'org-a', FIXED);
      await job('other', 'acme/other', '51', 'org-a', 'acme/other');
      await job('lesson', FACTORY, '100', 'org-a', FIXED, { originatingGoalId: 'broken' });
      await job('about-factory', FACTORY, '100', 'org-a', FACTORY, { originatingGoalId: 'broken' });
      await job('revision', FACTORY, '100', 'org-a', FIXED, { commissioned: { spec: { originatingGoalId: 'broken' } } });
      await appendEvent(pool, learned('settled', FIXED));
    });

    it('is what it filed about the repo whose run it answered, which leaves no doubt whose the name is', async () => {
      expect(await seen(FIXED, '50', 'org-a')).toEqual(['broken', 'lesson', 'revision', 'settled']);
      expect(await seen('acme/other', '51', 'org-a')).toEqual(['other']);
      expect(await seen(FIXED, '52', 'org-a')).toEqual([]);
      expect(await seen(FIXED, '50', 'org-b')).toEqual([]);
    });

    it('comes after what is remembered of that repo, though not its runs', async () => {
      store.scopeReads({ repo: FACTORY, repoId: '100', orgId: 'org-a', unstamped: false, answers: 'broken' });
      const read = (await store.list()).map((e) => `${e.goalId}: ${e.type}`);
      expect(read).toEqual([
        'broken: memory-written',
        'lesson: resumed',
        'lesson: memory-written',
        'about-factory: resumed',
        'about-factory: memory-written',
        'revision: resumed',
        'revision: memory-written',
        'settled: memory-written',
      ]);
      expect(await seen(FACTORY, '100', 'org-a')).toEqual(['lesson', 'about-factory', 'revision']);
    });
  });
});
