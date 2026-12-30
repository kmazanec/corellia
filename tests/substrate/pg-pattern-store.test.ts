/**
 * The Postgres pattern store against the shared contract. Needs a live database:
 *   DATABASE_URL=postgres://postgres:corellia@localhost:54329/postgres npx vitest run tests/substrate
 */

import { describe, expect, it } from 'vitest';
import { PgPatternStore } from '../../src/substrate/pg-pattern-store.js';
import { describePatternStoreContract } from './pattern-store-contract.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];

/** The table as a database made with a column for each goal's own decision has it. */
const TABLE_WITH_DECISIONS = `
  CREATE TABLE corellia_patterns (
    shape text PRIMARY KEY, decision jsonb, status text NOT NULL,
    uses int NOT NULL DEFAULT 0, successes int NOT NULL DEFAULT 0, failures int NOT NULL DEFAULT 0
  )`;

async function open(prepare?: string) {
  const { pool, drop } = await isolatedPool(DB_URL!, 'patterns');
  if (prepare !== undefined) await pool.query(prepare);
  const store = new PgPatternStore(pool);
  await store.ensureSchema();
  return {
    pool,
    store,
    seed: async (row: { shape: string; status: string; uses: number; successes: number; failures: number }) => {
      await pool.query(
        'INSERT INTO corellia_patterns (shape, status, uses, successes, failures) VALUES ($1, $2, $3, $4, $5)',
        [row.shape, row.status, row.uses, row.successes, row.failures],
      );
    },
    close: drop,
  };
}

describe.skipIf(DB_URL === undefined)('PgPatternStore (integration)', () => {
  describePatternStoreContract('Postgres', () => open());
  describePatternStoreContract('Postgres, on a table with a decision column', () => open(TABLE_WITH_DECISIONS));

  it('counts every tree when workers finish at the same moment', async () => {
    const { store, close } = await open();
    const key = 'deliver-intent:production:area-code:text => implement';
    await Promise.all(Array.from({ length: 8 }, () => store.record(key, 'success')));
    expect(await store.find(key)).toMatchObject({ uses: 8, successes: 8 });
    await close();
  });

  it('gives no reader the text of a goal kept in a decision column', async () => {
    const { pool, store, close } = await open(TABLE_WITH_DECISIONS);
    const key = 'deliver-intent:production:area-code:text => implement';
    await pool.query(
      `INSERT INTO corellia_patterns VALUES ($1, $2, 'provisional', 2, 2, 0)`,
      [key, JSON.stringify({ kind: 'split', children: [{ title: 'Bill Acme' }] })],
    );
    const seen = [await store.match('deliver-intent:production:area-code:text'), await store.find(key), await store.list()];
    expect(JSON.stringify(seen)).not.toContain('Acme');
    expect(seen[0]).toMatchObject({ shape: key });
    await close();
  });
});
