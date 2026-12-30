/** Requires a live Postgres (DATABASE_URL); the suite is skipped without one. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';

import { openPool } from '../../src/substrate/pg-pool.js';

const DB_URL = process.env['DATABASE_URL'];

describe.skipIf(!DB_URL)('a pool whose connections are cut', () => {
  let pool: pg.Pool;
  let admin: pg.Pool;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    pool = openPool(DB_URL!);
    admin = openPool(DB_URL!);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await pool.end();
    await admin.end();
  });

  const pidOf = async (c: pg.Pool | pg.PoolClient) => (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
  const cut = (pid: number) => admin.query('SELECT pg_terminate_backend($1)', [pid]);

  it('serves the next query when an idle one is lost', async () => {
    await cut(await pidOf(pool));
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalledWith('[postgres] an idle connection was lost (57P01)'));
    expect(await pidOf(pool)).toBeGreaterThan(0);
  });

  it('fails only the work under way when one in use is lost', async () => {
    const client = await pool.connect();
    await client.query('BEGIN');
    const gone = new Promise<void>((resolve) => client.once('end', resolve));
    await cut(await pidOf(client));
    await gone;
    await expect(client.query('SELECT 1')).rejects.toThrow();
    client.release(true);
    expect(await pidOf(pool)).toBeGreaterThan(0);
  });
});
