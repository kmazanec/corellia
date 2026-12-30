/**
 * The Drizzle mirror must match the DDL the factory owns: selecting every
 * mirrored column from a freshly created schema fails if one is missing or
 * misnamed.
 */

import { getTableColumns, getTableName } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';

import * as schema from '../src/db/schema.js';
import { ensureControlPlaneSchema } from '../src/factory.js';
import { isolatedPool } from './pg-schema.js';

const url = process.env['DATABASE_URL'];

const TABLES = [
  schema.corelliaGithubApp,
  schema.corelliaOrgs,
  schema.corelliaUsers,
  schema.corelliaMemberships,
  schema.corelliaRepoAccess,
  schema.corelliaSessions,
  schema.corelliaOrgKeys,
  schema.corelliaRepos,
  schema.corelliaRepoRemovals,
  schema.corelliaEnvelope,
  schema.corelliaSpendCaps,
  schema.corelliaSpend,
  schema.corelliaBilling,
  schema.corelliaOrgBilling,
  schema.corelliaUsageOutbox,
];

describe.skipIf(url === undefined)('control-plane schema', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ pool, drop } = await isolatedPool(url!, 'cp'));
    await Promise.all([ensureControlPlaneSchema(pool), ensureControlPlaneSchema(pool), ensureControlPlaneSchema(pool)]);
  });
  afterAll(async () => {
    await drop();
  });

  it.each(TABLES.map((t) => [getTableName(t), t] as const))('mirrors every column of %s', async (name, table) => {
    expect(await drizzle(pool).select().from(table)).toEqual([]);
    const { rows } = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND table_schema = current_schema()`,
      [name],
    );
    const mirrored = Object.values(getTableColumns(table)).map((c) => c.name);
    expect(mirrored.sort()).toEqual(rows.map((r) => r.column_name).sort());
  });
});
