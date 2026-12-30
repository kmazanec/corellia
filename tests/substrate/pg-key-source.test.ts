/** Requires a live Postgres (DATABASE_URL); the suite is skipped without one. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';

import { PgWorkerLink } from '../../src/substrate/pg-worker-link.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];

describe.skipIf(!DB_URL)('PgWorkerLink.recordKeySource', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;
  let link: PgWorkerLink;

  beforeAll(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'keysource'));
    link = new PgWorkerLink(pool);
    await link.ensureSchema();
  });
  afterAll(async () => {
    await drop?.();
  });

  it('writes on the job a worker holds, and on no other', async () => {
    for (const [id, worker] of [['mine', 'w1'], ['theirs', 'w2']]) {
      await pool.query(
        `INSERT INTO corellia_jobs (id, repo, title, input, state, created_at, updated_at, worker_id)
         VALUES ($1, 'acme/widgets', 'Job', '{}', 'running', 0, 0, $2)`,
        [id, worker],
      );
      await link.recordKeySource(id!, 'w1', 'org', 'k1');
    }
    const { rows } = await pool.query('SELECT id, key_source, key_id FROM corellia_jobs ORDER BY id');
    expect(rows).toEqual([
      { id: 'mine', key_source: 'org', key_id: 'k1' },
      { id: 'theirs', key_source: null, key_id: null },
    ]);

    await link.finish('mine', 'w1', 'blocked', 'the key was refused\0');
    expect((await pool.query(`SELECT state, detail, key_source, key_id FROM corellia_jobs WHERE id = 'mine'`)).rows).toEqual([
      { state: 'blocked', detail: 'the key was refused\ufffd', key_source: 'org', key_id: 'k1' },
    ]);
  });
});
