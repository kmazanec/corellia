/**
 * Event sources against real storage. The Postgres suite needs a live
 * database and runs only when DATABASE_URL is set, like the factory's
 * tests/substrate/pg-stores.test.ts.
 */

import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appendEvent, PgEventStore, sampleRun } from '../src/factory.js';
import { JsonlEventSource } from '../src/events/jsonl-event-source.js';
import { PgEventSource } from '../src/events/pg-event-source.js';
import { isolatedPool } from './pg-schema.js';

describe('JsonlEventSource', () => {
  const dir = mkdtempSync(join(tmpdir(), 'console-jsonl-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads each line once, skips bad ones, and sees appends', async () => {
    const path = join(dir, 'events.jsonl');
    const events = sampleRun({ jobId: 'j', title: 'J', startAt: 0 });
    writeFileSync(path, [JSON.stringify(events[0]), 'not json', JSON.stringify(events[1])].join('\n') + '\n');
    const source = new JsonlEventSource(path);

    const first = await source.next(10);
    expect(first.map((s) => s.seq)).toEqual([1, 3]);
    expect(await source.next(10)).toEqual([]);

    appendFileSync(path, JSON.stringify(events[2]) + '\n');
    expect((await source.next(10)).map((s) => s.event.type)).toEqual([events[2]!.type]);
    expect(await new JsonlEventSource(join(dir, 'missing.jsonl')).next(10)).toEqual([]);
  });
});

const DB_URL = process.env['DATABASE_URL'];

describe.skipIf(!DB_URL)('PgEventSource (integration)', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'src'));
    await new PgEventStore(pool).ensureSchema();
  });
  afterAll(async () => {
    await drop();
  });

  it('reads back what the factory store appended, in id order, from a cursor', async () => {
    const store = new PgEventStore(pool);
    const events = sampleRun({ jobId: 'pg-round-trip', title: 'pg round trip', startAt: 0 });
    for (const e of events) await store.append(e);

    const source = new PgEventSource(pool);
    const page = [...(await source.next(5)), ...(await source.next(10_000))];
    expect(page.map((s) => s.event)).toEqual(events);
    expect(page.every((s, i) => i === 0 || s.seq > page[i - 1]!.seq)).toBe(true);
    expect(await source.next(10)).toEqual([]);
  });

  it('gives an event once, late, when its writer committed after later ones', async () => {
    const source = new PgEventSource(pool);
    while ((await source.next(1000)).length > 0);
    const event = (detail: string) => ({ type: 'transport-retry' as const, at: 1, goalId: 'g', detail });
    const given = async () => (await source.next(10)).map((s) => (s.event.type === 'transport-retry' ? s.event.detail : s.event.type));
    const slow = await pool.connect();
    await slow.query('BEGIN');
    await appendEvent(slow, event('slow'));
    const undone = await pool.connect();
    await undone.query('BEGIN');
    await appendEvent(undone, event('undone'));
    await undone.query('ROLLBACK');
    undone.release();
    await appendEvent(pool, event('fast'));
    await pool.query(`INSERT INTO corellia_events (at, goal_id, type, payload) VALUES (1, 'g', 'nonsense', '{}')`);
    expect(await given()).toEqual(['fast']);
    expect(await given()).toEqual([]);
    await slow.query('COMMIT');
    slow.release();
    await appendEvent(pool, event('next'));
    expect(await given()).toEqual(['slow', 'next']);
    expect(await given()).toEqual([]);
  });
});
