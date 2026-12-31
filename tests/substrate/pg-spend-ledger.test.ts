/**
 * What an org is charged for a job on the operator's key (ADR-063), however the
 * job's runs end. Requires a live Postgres (DATABASE_URL); skipped without one.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';

import type { BilledTerms } from '../../src/contract/credentials.js';
import { JOB_LEASE_MS } from '../../src/contract/jobs.js';
import { DEFERRAL_DELAYS_MS } from '../../src/substrate/deferral.js';
import { appendEvent, PgEventStore } from '../../src/substrate/pg-event-store.js';
import { enqueueJob } from '../../src/substrate/pg-enqueue.js';
import { PgWorkerLink } from '../../src/substrate/pg-worker-link.js';
import { putBilling, putOrg, putOrgKey } from '../credentials/control-plane-rows.js';
import { commission, modelCall } from './job-queue-contract.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];
const REPO = 'acme/widgets';
const TERMS: BilledTerms = { customerId: 'cus_acme', markupBps: 2_000 };

describe.skipIf(!DB_URL)('the spend ledger', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;
  let link: PgWorkerLink;
  let now: number;
  let currentJob: string;

  beforeEach(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'ledger'));
    now = Date.UTC(2026, 10, 10);
    link = new PgWorkerLink(pool, { now: () => now });
    await link.ensureSchema();
    await new PgEventStore(pool).ensureSchema();
    await putOrg(pool, { id: '1', login: 'acme' });
    await pool.query(
      `INSERT INTO corellia_repos (slug, org_id, enabled_by, default_branch, status, created_at, updated_at) VALUES ($1, '1', 'ada', 'main', 'ready', 0, 0)`,
      [REPO],
    );
    for (const id of ['w1', 'w2']) await link.register({ id, repos: [REPO], host: 'h' });
  });
  afterEach(async () => {
    await drop();
  });

  const enqueue = async (spendCeilingUsd?: number): Promise<string> => {
    const input = { ...commission([]), ...(spendCeilingUsd === undefined ? {} : { spendCeilingUsd }) };
    await enqueueJob(pool, { ...input, scope: [`src/${input.id}`] }, REPO, { orgId: '1', commissionedBy: 'ada', now: () => now });
    return input.id;
  };
  /** Claim the job and settle what it runs on, as a worker does before it starts. */
  const run = async (jobId: string, worker = 'w1', terms: BilledTerms | null = TERMS) => {
    const claimed = await link.claim(worker, [REPO]);
    expect(claimed?.job.id).toBe(jobId);
    await link.recordKeySource(jobId, worker, 'house', null, ...(terms ? [terms] : []));
    return claimed!.job;
  };
  const spend = (jobId: string, usd: number, workerId = 'w1') => appendEvent(pool, modelCall(jobId, usd), { jobId, workerId });
  const park = async (jobId: string, worker = 'w1') => {
    await link.park(jobId, worker, { question: 'q?', options: [], deadline: now + 1_000_000 });
    await pool.query(`UPDATE corellia_jobs SET state = 'queued', answer = 'a' WHERE id = $1`, [jobId]);
  };
  const runs = async () => (await pool.query('SELECT run, cost_micros::int AS cost, counted_micros::int AS counted, charged_micros::int AS charged FROM corellia_spend ORDER BY job_id, run')).rows;
  const owed = async () => (await pool.query('SELECT job_id, run, customer_id, amount_micros::int AS amount FROM corellia_usage_outbox ORDER BY run')).rows;

  it.each(['done', 'failed', 'blocked'] as const)('charges a job that ended %s for what it spent, plus the markup', async (outcome) => {
    const job = await enqueue();
    await run(job);
    await spend(job, 1.25);
    await spend(job, 0.000_003);
    await link.finish(job, 'w1', outcome);
    expect(await runs()).toEqual([{ run: 1, cost: 1_250_003, counted: 1_500_003, charged: 1_500_003 }]);
    expect(await owed()).toEqual([{ job_id: job, run: 1, customer_id: 'cus_acme', amount: 1_500_003 }]);
  });

  it('charges each run of a parked job for its own calls, and nothing for one cancelled before it ran', async () => {
    const job = await enqueue();
    await run(job);
    await spend(job, 1);
    await park(job);
    await run(job);
    await spend(job, 2);
    await link.finish(job, 'w1', 'done');
    expect((await owed()).map((row) => [row.run, row.amount])).toEqual([
      [1, 1_200_000],
      [2, 2_400_000],
    ]);

    const cancelled = await enqueue();
    await pool.query(`UPDATE corellia_jobs SET state = 'cancelled' WHERE id = $1`, [cancelled]);
    expect(await owed()).toHaveLength(2);
  });

  it('does not charge a run the factory cut short, though it counts against the caps', async () => {
    const job = await enqueue();
    await run(job);
    await spend(job, 1);
    now += JOB_LEASE_MS + 1;

    // The next claim finds the first worker gone. What that one still logs is not the second one's to charge.
    await run(job, 'w2');
    await spend(job, 0.5, 'w1');
    await spend(job, 2, 'w2');
    await link.finish(job, 'w2', 'done');
    const interrupted = await enqueue();
    await run(interrupted);
    await spend(interrupted, 3);
    await link.finish(interrupted, 'w1', 'interrupted');

    expect(await owed()).toEqual([{ job_id: job, run: 2, customer_id: 'cus_acme', amount: 2_400_000 }]);
    expect(await runs()).toEqual([
      { run: 1, cost: 1_000_000, counted: 1_000_000, charged: 0 },
      { run: 2, cost: 2_500_000, counted: 2_900_000, charged: 2_400_000 },
      { run: 1, cost: 3_000_000, counted: 3_000_000, charged: 0 },
    ]);
  });

  it.each([
    ['tells the queue that it let go', () => link.letGo(currentJob, 'w1')],
    ['reports a finish that comes too late', () => link.finish(currentJob, 'w1', 'done')],
  ])('counts what a lost run spent after the job ended, once, when its worker %s', async (_how, tell) => {
    const job = (currentJob = await enqueue());
    await run(job);
    now += JOB_LEASE_MS + 1;
    await run(job, 'w2');
    await spend(job, 0.25, 'w1');
    await tell();
    expect(await runs()).toEqual([]); // the second run is still going, and settles this with its own

    await spend(job, 2, 'w2');
    await link.finish(job, 'w2', 'done');
    await spend(job, 0.5, 'w1');
    await tell();
    await tell();
    expect(await runs()).toEqual([
      { run: 1, cost: 2_250_000, counted: 2_650_000, charged: 2_400_000 },
      { run: 2, cost: 500_000, counted: 500_000, charged: 0 },
    ]);
    expect(await owed()).toMatchObject([{ run: 1, amount: 2_400_000 }]);
    expect((await pool.query('SELECT state, worker_id FROM corellia_jobs')).rows).toEqual([{ state: 'done', worker_id: 'w2' }]);
  });

  it('settles a job however often an outage puts it off, and charges none of those runs', async () => {
    const job = await enqueue();
    await run(job);
    await spend(job, 1);
    now += JOB_LEASE_MS + 1;
    for (let outage = 0; outage < 2; outage += 1) {
      await run(job, 'w2');
      await spend(job, 0.5, 'w1'); // the lost worker is still finishing its call
      expect(await link.defer(job, 'w2', 'GitHub was down')).toBe('deferred');
      now += DEFERRAL_DELAYS_MS[outage]! + 1;
    }
    expect(await runs()).toMatchObject([{ run: 1, cost: 1_000_000 }, { run: 2, cost: 500_000 }, { run: 3, cost: 500_000 }]);
    expect(await owed()).toEqual([]);
  });

  it('never charges for what ran free of charge or on the org\'s own key, before or after a switch', async () => {
    const job = await enqueue();
    await run(job, 'w1', null);
    await spend(job, 4);
    await park(job);
    await run(job, 'w1', TERMS);
    await spend(job, 1);
    await park(job);
    await link.claim('w1', [REPO]);
    await link.recordKeySource(job, 'w1', 'org', 'k1');
    await spend(job, 8);
    await link.finish(job, 'w1', 'done');
    expect(await owed()).toEqual([{ job_id: job, run: 2, customer_id: 'cus_acme', amount: 1_200_000 }]);
  });

  it('counts a call with no reported price against the caps, and charges nothing for it', async () => {
    const job = await enqueue();
    await run(job);
    await appendEvent(pool, { type: 'produced', at: 1, goalId: job, usage: { promptTokens: 30_000, completionTokens: 10_000 } }, { jobId: job, workerId: 'w1' });
    await link.finish(job, 'w1', 'done');
    expect(await runs()).toEqual([{ run: 1, cost: 1_000_000, counted: 1_000_000, charged: 0 }]);
    expect(await owed()).toEqual([]);
  });

  it('records the stop, the spend, and the usage owed together, or none of them', async () => {
    const job = await enqueue();
    await run(job);
    await spend(job, 1);
    await pool.query(`INSERT INTO corellia_usage_outbox (id, job_id, run, org_id, customer_id, amount_micros, created_at) VALUES ('x', $1, 1, '1', 'c', 1, 0)`, [job]);
    await expect(link.finish(job, 'w1', 'done')).rejects.toThrow(/duplicate key/);
    expect((await pool.query('SELECT state FROM corellia_jobs')).rows).toEqual([{ state: 'running' }]);
    expect(await runs()).toEqual([]);

    await pool.query('DELETE FROM corellia_usage_outbox');
    await link.finish(job, 'w1', 'done');
    await link.finish(job, 'w1', 'done');
    expect(await owed()).toHaveLength(1);
  });

  describe('a cap on an org that is billed', () => {
    const cap = (scope: string, usd: number) =>
      pool.query(
        `INSERT INTO corellia_spend_caps (org_id, scope, cap_micros, set_by, set_at) VALUES ('1', $1, $2, 'ada', 0)
         ON CONFLICT (org_id, scope, user_id) DO UPDATE SET cap_micros = excluded.cap_micros`,
        [scope, usd * 1_000_000],
      );

    beforeEach(() => putBilling(pool, '1'));

    it('counts the markup, so the bill stays inside it', async () => {
      await cap('org', 12);
      const job = await enqueue();
      expect(await run(job)).toMatchObject({ input: { spendCeilingUsd: 10 } });
      const next = await enqueue();
      expect((await link.holds())[0]).toMatchObject({ jobId: next, reason: 'spend-cap', detail: expect.stringContaining('$12.00 held by running jobs') as string });
      await spend(job, 10);
      await link.finish(job, 'w1', 'done');
      expect(await owed()).toMatchObject([{ amount: 12_000_000 }]);
      expect(await link.claim('w1', [REPO])).toBeNull();
    });

    it("counts cost alone toward the factory admin's limit, which an org on its own key does not meet", async () => {
      await cap('house', 6);
      expect(await run(await enqueue())).toMatchObject({ input: { spendCeilingUsd: 6 } });
      const next = await enqueue(5);
      expect(await link.claim('w2', [REPO])).toBeNull();
      await putOrgKey(pool, '1', 'openrouter', 'sk-or-acme');
      expect((await link.claim('w2', [REPO]))?.job).toMatchObject({ id: next, input: { spendCeilingUsd: 5 } });
    });
  });
});
