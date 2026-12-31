/** Removing a repo from the registry (ADR-054). Requires a live Postgres (DATABASE_URL); skipped without one. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';

import { JOB_LEASE_MS, type EnqueueOptions } from '../../src/contract/jobs.js';
import { appendEvent } from '../../src/substrate/pg-event-store.js';
import { enqueueJob } from '../../src/substrate/pg-enqueue.js';
import { readRemovals, removeRepo, type Registration } from '../../src/substrate/pg-repo-removal.js';
import { readRepoSettings } from '../../src/substrate/pg-repo-settings.js';
import { PgWorkerLink } from '../../src/substrate/pg-worker-link.js';
import { commission, modelCall } from './job-queue-contract.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];
const WIDGETS: Registration = { slug: 'acme/widgets', githubId: '42', orgId: '1' };

describe.skipIf(!DB_URL)('removing a repo', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;
  let link: PgWorkerLink;
  let now: number;

  beforeEach(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'removal'));
    now = 1_000_000;
    link = new PgWorkerLink(pool, { now: () => now });
    await link.ensureSchema();
    await link.register({ id: 'w1', repos: ['*'], host: 'h' });
    await register(WIDGETS);
  });
  afterEach(async () => {
    await drop();
  });

  const register = ({ slug, githubId, orgId }: Registration) =>
    pool.query(
      `INSERT INTO corellia_repos (slug, github_id, org_id, enabled_by, default_branch, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'ada', 'main', 'ready', 0, 0)`,
      [slug, githubId, orgId],
    );
  const enqueue = async (repo: string, opts: EnqueueOptions = {}): Promise<string> => {
    const input = commission([`src/${Math.random()}`]);
    await enqueueJob(pool, input, repo, { ...opts, now: () => now });
    return input.id;
  };
  const jobs = async () => {
    const { rows } = await pool.query<{ id: string; state: string; detail: string | null }>('SELECT id, state, detail FROM corellia_jobs');
    return Object.fromEntries(rows.map(({ id, state, detail }) => [id, { state, detail }]));
  };
  const registered = async () => (await pool.query<{ slug: string }>('SELECT slug FROM corellia_repos ORDER BY slug')).rows.map((r) => r.slug);

  /** Remove as the control plane does: in one transaction, undone if it throws. */
  const remove = async (repo: Registration = WIDGETS) => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const removal = await removeRepo(c, repo, 'ada', now);
      await c.query('COMMIT');
      return removal;
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    } finally {
      c.release();
    }
  };

  it('is refused while a job runs on the repo, and changes nothing', async () => {
    await link.setEnvelope(WIDGETS.slug, { limitUsd: 5, periodMs: null });
    const running = await enqueue(WIDGETS.slug, { orgId: '1' });
    await link.claim('w1', ['*']);
    const waiting = await enqueue(WIDGETS.slug, { orgId: '1' });
    expect(await remove()).toEqual({ outcome: 'busy', running: 1 });
    expect(await registered()).toEqual(['acme/widgets']);
    expect(await jobs()).toEqual({ [running]: { state: 'running', detail: null }, [waiting]: { state: 'queued', detail: null } });
    expect(await readRemovals(pool, ['42'])).toEqual(new Map());
  });

  it('ends the jobs that wait on it, and takes its registration and envelope but no history', async () => {
    await link.setEnvelope(WIDGETS.slug, { limitUsd: 5, periodMs: null });
    const parked = await enqueue(WIDGETS.slug, { orgId: '1' });
    await link.claim('w1', ['*']);
    await appendEvent(pool, modelCall(parked, 2), { jobId: parked, workerId: 'w1' });
    await link.park(parked, 'w1', { question: 'q?', options: [], deadline: now + 9_000 });
    const finished = await enqueue(WIDGETS.slug, { orgId: '1' });
    await link.claim('w1', ['*']);
    await link.finish(finished, 'w1', 'done');
    const queued = await enqueue(WIDGETS.slug, { orgId: '1' });
    const operators = await enqueue(WIDGETS.slug);

    expect(await remove()).toEqual({ outcome: 'removed', status: 'ready' });
    const detail = 'acme/widgets was removed from the factory by ada. If this work is still wanted, enable the repo again and commission it anew.';
    expect(await jobs()).toEqual({
      [parked]: { state: 'blocked', detail },
      [queued]: { state: 'blocked', detail },
      [operators]: { state: 'blocked', detail },
      [finished]: { state: 'done', detail: null },
    });
    expect((await pool.query(`SELECT brief, answer, affinity_worker_id FROM corellia_jobs WHERE id = $1`, [parked])).rows).toEqual([{ brief: null, answer: null, affinity_worker_id: null }]);
    expect(await registered()).toEqual([]);
    expect((await pool.query('SELECT * FROM corellia_envelope')).rows).toEqual([]);
    expect((await pool.query('SELECT job_id, cost_micros FROM corellia_spend')).rows).toEqual([{ job_id: parked, cost_micros: '2000000' }]);
    expect((await pool.query('SELECT count(*)::int AS n FROM corellia_events')).rows).toEqual([{ n: 1 }]);
    expect(await link.claim('w1', ['*'])).toBeNull();
    expect(await remove()).toEqual({ outcome: 'not-registered' });
  });

  it("counts a job whose worker went silent as waiting, and settles what it had spent", async () => {
    const lost = await enqueue(WIDGETS.slug, { orgId: '1' });
    await link.claim('w1', ['*']);
    await appendEvent(pool, modelCall(lost, 3), { jobId: lost, workerId: 'w1' });
    now += JOB_LEASE_MS + 1;
    expect(await remove()).toMatchObject({ outcome: 'removed' });
    expect(await jobs()).toMatchObject({ [lost]: { state: 'blocked' } });
    expect((await pool.query('SELECT cost_micros FROM corellia_spend')).rows).toEqual([{ cost_micros: '3000000' }]);
    // The silent worker comes back, and is told the job is not its own any more.
    expect(await link.heartbeat('w1')).toBe(false);
    await link.finish(lost, 'w1', 'done');
    expect(await jobs()).toMatchObject({ [lost]: { state: 'blocked' } });
  });

  it('touches no other repo, whatever name it has or had, and no other org', async () => {
    await register({ slug: 'acme/gadgets', githubId: '43', orgId: '1' });
    const others = [
      await enqueue('acme/gadgets', { orgId: '1' }),
      await enqueue('acme/widgets', { orgId: '1', repoId: '41' }), // the repo that had the name before
      await enqueue('acme/widgets', { orgId: '2', repoId: '42' }), // the org that had the repo before
    ];
    await pool.query(`INSERT INTO corellia_jobs (id, repo, title, input, state, created_at, updated_at) VALUES ('any-checkout', 'acme/widgets', 't', '{}', 'queued', 0, 0)`);
    await link.setEnvelope('acme/gadgets', { limitUsd: 5, periodMs: null });
    await remove();
    const left = await jobs();
    for (const id of [...others, 'any-checkout']) expect(left[id], id).toEqual({ state: 'queued', detail: null });
    expect(await registered()).toEqual(['acme/gadgets']);
    expect((await pool.query('SELECT repo FROM corellia_envelope')).rows).toEqual([{ repo: 'acme/gadgets' }]);
    expect(await readRemovals(pool, ['41', '42', '43'])).toEqual(new Map([['42', 1]]));
  });

  it('does nothing when the name has passed to another repo since the registration was read', async () => {
    await pool.query(`UPDATE corellia_repos SET github_id = '99'`);
    expect(await remove()).toEqual({ outcome: 'not-registered' });
    expect(await registered()).toEqual(['acme/widgets']);
    expect(await readRemovals(pool, ['42', '99'])).toEqual(new Map());
  });

  it('is counted, and a repo registered again knows how many times it went', async () => {
    for (const removals of [0, 1, 2]) {
      expect(await readRepoSettings(pool, WIDGETS.slug)).toMatchObject({ removals });
      await remove();
      expect(await readRemovals(pool, ['42'])).toEqual(new Map([['42', removals + 1]]));
      await register(WIDGETS);
    }
  });

  it('leaves no record of a repo known only by its name', async () => {
    const byName = { slug: 'acme/legacy', githubId: null, orgId: '1' };
    await register(byName);
    const waiting = await enqueue(byName.slug, { orgId: '1' });
    expect(await remove(byName)).toMatchObject({ outcome: 'removed' });
    expect(await jobs()).toMatchObject({ [waiting]: { state: 'blocked' } });
    expect((await pool.query('SELECT * FROM corellia_repo_removals')).rows).toEqual([]);
  });

  it('never removes a repo out from under a claim made at the same moment', async () => {
    for (let round = 0; round < 12; round++) {
      const id = await enqueue(WIDGETS.slug, { orgId: '1' });
      const claiming = round % 2 === 0 ? link.claim('w1', ['*']) : null;
      const removing = remove();
      const [claimed, { outcome }] = await Promise.all([claiming ?? link.claim('w1', ['*']), removing]);
      expect([claimed?.job.id ?? null, outcome]).toEqual(claimed ? [id, 'busy'] : [null, 'removed']);
      if (claimed) await link.finish(id, 'w1', 'done');
      else await register(WIDGETS);
    }
  });
});
