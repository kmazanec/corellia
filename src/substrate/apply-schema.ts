/** Creating and changing tables from any number of processes that start at once. */

import type pg from 'pg';

/** The advisory-lock key that serialises schema changes (arbitrary, fixed). */
const SCHEMA_LOCK = 0x636f7232;

/** Run idempotent DDL in one transaction, one process at a time. */
export async function applySchema(pool: pg.Pool, statements: readonly string[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
    for (const ddl of statements) await client.query(ddl);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** SQL that is true when `table` has `column`, for a change that has to be made once. */
export const columnExists = (table: string, column: string): string =>
  `EXISTS (SELECT FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}' AND column_name = '${column}')`;
