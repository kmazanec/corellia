/**
 * The event stores memory must behave identically on. A suite runs its cases
 * once per entry; the Postgres one works in a schema of its own and is skipped
 * when no database is configured.
 */

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe } from 'vitest';
import type { EventStore } from '../../src/contract/events.js';
import { JsonlEventStore } from '../../src/eventlog/jsonl-store.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { PgEventStore } from '../../src/substrate/pg-event-store.js';

interface OpenedStore {
  store: EventStore;
  close(): Promise<void>;
}

const DB_URL = process.env['DATABASE_URL'];

const STORES: { name: string; available: boolean; open: () => Promise<OpenedStore> }[] = [
  {
    name: 'in memory',
    available: true,
    open: async () => ({ store: new InMemoryEventStore(), close: async () => {} }),
  },
  {
    name: 'JSONL',
    available: true,
    open: async () => {
      const dir = mkdtempSync(join(tmpdir(), 'corellia-memory-'));
      return {
        store: new JsonlEventStore(join(dir, 'events.jsonl')),
        close: async () => rmSync(dir, { recursive: true, force: true }),
      };
    },
  },
  { name: 'Postgres', available: DB_URL !== undefined && DB_URL !== '', open: openPostgres },
];

/** Declare a suite that runs on every store, with a fresh one for each case. */
export function describeOnEveryStore(title: string, body: (store: () => EventStore) => void): void {
  for (const { name, available, open } of STORES) {
    describe.skipIf(!available)(`${title} (${name})`, () => {
      let opened: OpenedStore;
      beforeEach(async () => {
        opened = await open();
      });
      afterEach(() => opened.close());
      body(() => opened.store);
    });
  }
}

async function openPostgres(): Promise<OpenedStore> {
  const schema = `memory_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: DB_URL });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: DB_URL, options: `-c search_path=${schema}` });
  const store = new PgEventStore(pool);
  await store.ensureSchema();
  return {
    store,
    close: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}
