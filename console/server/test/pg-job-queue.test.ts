/**
 * The production pairing — the factory's PgWorkerLink (raw pg) and the control
 * plane's PgJobQueue (Drizzle) over one database — held to the same job-queue
 * contract as the in-memory reference. Needs DATABASE_URL.
 */

import { describe, expect, it } from 'vitest';

import { describeImprovementQueueContract } from '../../../tests/substrate/improvement-queue-contract.js';
import {
  commission,
  describeJobQueueContract,
  modelCall,
  type QueueHarness,
} from '../../../tests/substrate/job-queue-contract.js';
import { describeSpendCapContract } from '../../../tests/substrate/spend-cap-contract.js';
import { appendEvent, ensureJobSchema, PgEventStore, PgWorkerLink } from '../src/factory.js';
import { PgJobQueue } from '../src/jobs/pg-job-queue.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];

async function postgresQueue(): Promise<QueueHarness> {
  const { pool, drop } = await isolatedPool(DB_URL!, 'jq');
  await ensureJobSchema(pool);
  const log = new PgEventStore(pool);
  await log.ensureSchema();
  let now = 0;
  const clock = { now: () => now };
  return {
    queue: new PgJobQueue(pool, clock),
    link: new PgWorkerLink(pool, clock),
    setNow: (ms) => {
      now = ms;
    },
    registerRepo: async (repo, { orgId, status, githubId = null }) => {
      await pool.query(
        `INSERT INTO corellia_repos (slug, org_id, enabled_by, default_branch, status, github_id, created_at, updated_at)
         VALUES ($1, $2, 'someone', 'main', $3, $4, 0, 0)
         ON CONFLICT (slug) DO UPDATE SET org_id = $2, status = $3, github_id = $4`,
        [repo, orgId, status, githubId],
      );
    },
    envelope: async (repo) => {
      const { rows } = await pool.query('SELECT * FROM corellia_envelope WHERE repo = $1', [repo]);
      const [row] = rows;
      return row
        ? {
            limitUsd: row.limit_usd,
            spentUsd: row.spent_usd,
            periodMs: row.period_ms === null ? null : Number(row.period_ms),
            periodStart: Number(row.period_start),
          }
        : null;
    },
    setSpendCap: async (orgId, holder, capUsd) => {
      const [scope, userId] = typeof holder === 'string' ? [holder, ''] : ['user', holder.userId];
      await pool.query('DELETE FROM corellia_spend_caps WHERE org_id = $1 AND scope = $2 AND user_id = $3', [orgId, scope, userId]);
      if (capUsd === null) return;
      await pool.query(
        `INSERT INTO corellia_spend_caps (org_id, scope, user_id, cap_micros, set_by, set_at) VALUES ($1, $2, $3, $4, 'someone', 0)`,
        [orgId, scope, userId, capUsd * 1_000_000],
      );
    },
    spend: async (jobId, usd) => {
      const { rows } = await pool.query<{ worker_id: string }>('SELECT worker_id FROM corellia_jobs WHERE id = $1', [jobId]);
      await appendEvent(pool, modelCall(jobId, usd), { jobId, workerId: rows[0]!.worker_id });
    },
    close: drop,
  };
}

const NAME = 'postgres (PgWorkerLink + Drizzle PgJobQueue)';
describeJobQueueContract(NAME, postgresQueue, { skip: !DB_URL });
describeImprovementQueueContract(NAME, postgresQueue, { skip: !DB_URL });
describeSpendCapContract(NAME, postgresQueue, { skip: !DB_URL });

describe.skipIf(!DB_URL)('postgres claim under concurrency', () => {
  it('never lets two workers hold overlapping scopes, however the claims race', async () => {
    const { pool, drop } = await isolatedPool(DB_URL!, 'race', 12);
    await ensureJobSchema(pool);
    const repo = `repo-race-${Date.now()}`;
    const queue = new PgJobQueue(pool);
    const links = Array.from({ length: 8 }, () => new PgWorkerLink(pool));
    try {
      for (let i = 0; i < 6; i++) await queue.enqueue(commission(['src/shared']), repo);
      await queue.enqueue(commission(['src/elsewhere']), repo);
      for (let i = 0; i < links.length; i++) await links[i]!.register({ id: `w${i}-${repo}`, repos: [repo], host: 'h' });

      const claims = await Promise.all(links.map((l, i) => l.claim(`w${i}-${repo}`, [repo])));
      const won = claims.filter((c) => c !== null).map((c) => c!.job.input.scope[0]);
      expect(won.sort()).toEqual(['src/elsewhere', 'src/shared']);
    } finally {
      await drop();
    }
  });
});
