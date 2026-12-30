/**
 * What becomes of rows written when jobs named their repo and commissioner, and
 * caps their user, by name alone. Requires a live Postgres (DATABASE_URL);
 * skipped without one.
 */

import { afterAll, beforeAll, expect, describe, it } from 'vitest';
import type pg from 'pg';

import { ensureJobSchema } from '../../src/substrate/job-schema.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];

describe.skipIf(!DB_URL)('rows that name repos and users by name alone', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'names'));
    await ensureJobSchema(pool);
    await pool.query('ALTER TABLE corellia_jobs DROP COLUMN repo_id, DROP COLUMN commissioned_by_id');
    await pool.query('ALTER TABLE corellia_spend DROP COLUMN user_id, ADD COLUMN login text');
    await pool.query("ALTER TABLE corellia_spend_caps DROP COLUMN user_id, ADD COLUMN login text NOT NULL DEFAULT '', ADD PRIMARY KEY (org_id, scope, login)");

    await pool.query(`INSERT INTO corellia_users (id, login, created_at, last_seen_at) VALUES ('7', 'Ada', 0, 2), ('6', 'ada', 0, 1)`);
    const repo = (slug: string, status: string, githubId: string) =>
      pool.query(
        `INSERT INTO corellia_repos (slug, org_id, enabled_by, default_branch, status, github_id, created_at, updated_at) VALUES ($1, 'acme', 'ada', 'main', $2, $3, 0, 0)`,
        [slug, status, githubId],
      );
    await repo('acme/ready', 'ready', '1');
    await repo('acme/disabled', 'disabled', '2');
    await repo('acme/revoked', 'revoked', '3');
    const job = (id: string, slug: string, orgId: string | null, by: string | null) =>
      pool.query(
        `INSERT INTO corellia_jobs (id, repo, title, input, state, created_at, updated_at, org_id, commissioned_by) VALUES ($1, $2, 't', '{}', 'queued', 0, 0, $3, $4)`,
        [id, slug, orgId, by],
      );
    await job('ready', 'acme/ready', 'acme', 'ada');
    await job('disabled', 'acme/disabled', 'acme', 'someone-renamed');
    await job('revoked', 'acme/revoked', 'acme', null);
    await job('another-org', 'acme/ready', 'zeta', null);
    await job('operator', 'acme/ready', null, null);
    await pool.query(`INSERT INTO corellia_spend (job_id, run, org_id, login, cost_micros, counted_micros, at) VALUES ('ready', 1, 'acme', 'ada', 1, 1, 0)`);
    await pool.query(
      `INSERT INTO corellia_spend_caps (org_id, scope, login, cap_micros, set_by, set_at)
       VALUES ('acme', 'org', '', 9, 'ada', 0), ('acme', 'user', 'ada', 5, 'ada', 0), ('acme', 'user', 'nobody', 5, 'ada', 0)`,
    );
    await ensureJobSchema(pool);
  });
  afterAll(async () => {
    await drop();
  });

  const repoIds = async () => Object.fromEntries((await pool.query('SELECT id, repo_id FROM corellia_jobs')).rows.map((r: { id: string; repo_id: string | null }) => [r.id, r.repo_id]));

  it('gives a job the id of the repo its org has registered, once, and never that of a repo no longer reachable', async () => {
    const filled = { ready: '1', disabled: '2', revoked: null, 'another-org': null, operator: null };
    expect(await repoIds()).toEqual(filled);
    await pool.query(`UPDATE corellia_repos SET status = 'ready', github_id = '30' WHERE slug = 'acme/revoked'`);
    await ensureJobSchema(pool);
    expect(await repoIds()).toEqual(filled);
  });

  it('gives commissions, spend, and caps to the user last seen with the login, and drops a cap that would bind nobody', async () => {
    const rows = async (sql: string) => (await pool.query(sql)).rows;
    expect(await rows(`SELECT id, commissioned_by_id AS by FROM corellia_jobs WHERE commissioned_by IS NOT NULL ORDER BY id`)).toEqual([
      { id: 'disabled', by: null },
      { id: 'ready', by: '7' },
    ]);
    expect(await rows('SELECT user_id FROM corellia_spend')).toEqual([{ user_id: '7' }]);
    expect(await rows('SELECT scope, user_id FROM corellia_spend_caps ORDER BY scope')).toEqual([
      { scope: 'org', user_id: '' },
      { scope: 'user', user_id: '7' },
    ]);
  });
});
