/** A job the CLI queues is one a worker can claim. Needs DATABASE_URL; skipped without it. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';

import type { CommissionInput } from '../../src/contract/brief.js';
import { enqueueJob } from '../../src/substrate/pg-enqueue.js';
import { PgWorkerLink } from '../../src/substrate/pg-worker-link.js';

const url = process.env['DATABASE_URL'];

const input: CommissionInput = {
  id: 'issue-add-widget-1',
  title: 'Add a widget tool',
  spec: { description: 'a widget', provenance: '// from docs/issues/add-widget.md' },
  scope: ['src/widget/'],
  budget: { attempts: 3, tokens: 1000, toolCalls: 10, wallClockMs: 60_000 },
};

describe.skipIf(!url)('enqueueJob', () => {
  const schema = `enqueue_${process.pid}_${Date.now().toString(36)}`;
  let admin: pg.Pool;
  let pool: pg.Pool;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  });
  afterAll(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  it('queues the commission whole, once', async () => {
    const first = await enqueueJob(pool, input, 'acme/widgets', { commissionedBy: 'operator' });
    expect(first).toMatchObject({ ok: true, job: { state: 'queued', kind: 'product', commissionedBy: 'operator' } });
    expect(await enqueueJob(pool, input, 'acme/widgets')).toMatchObject({ ok: false, error: 'conflict' });

    const link = new PgWorkerLink(pool);
    await link.register({ id: 'w1', repos: ['acme/widgets'], host: 'h' });
    expect((await link.claim('w1', ['acme/widgets']))?.job.input).toEqual(input);
  });
});
