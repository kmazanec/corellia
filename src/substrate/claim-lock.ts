import type pg from 'pg';

/** The advisory-lock key that serialises changes to the running set (arbitrary, fixed). */
const CLAIM_LOCK = 0x636f7231;

/** Until this transaction ends, let nobody else change which jobs are running. Taken before any row is locked. */
export async function lockRunningSet(c: pg.ClientBase): Promise<void> {
  await c.query('SELECT pg_advisory_xact_lock($1)', [CLAIM_LOCK]);
}
