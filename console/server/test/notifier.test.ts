/** The notifier gives back every connection it takes, or the process cannot stop. Needs DATABASE_URL. */

import type pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PgNotifier } from '../src/jobs/notifier.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];

describe.skipIf(!DB_URL)('the notifier', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;
  const inUse = () => pool.totalCount - pool.idleCount;

  beforeEach(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'notifier'));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await drop();
  });

  it('gives its connection back when it is closed while still connecting', async () => {
    const notifier = new PgNotifier(pool, () => {});
    const starting = notifier.start();
    await notifier.close();
    await starting;
    expect(inUse()).toBe(0);
  });

  it('gives its connection back when it cannot listen on it, and tries another', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    pool.once('connect', (client) => vi.spyOn(client, 'query').mockRejectedValueOnce(new Error('the connection was cut') as never));
    const heard = vi.fn();
    const notifier = new PgNotifier(pool, heard);
    await notifier.start();
    expect(inUse()).toBe(0);

    await vi.waitFor(async () => {
      await pool.query('NOTIFY corellia_events');
      expect(heard).toHaveBeenCalled();
    }, { timeout: 10_000, interval: 200 });
    await notifier.close();
    expect(inUse()).toBe(0);
  });
});
