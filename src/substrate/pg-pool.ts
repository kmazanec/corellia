/** Opens the Postgres pools the factory's long-lived processes run on. */

import pg from 'pg';

/**
 * A pool that outlives its connections. One that drops while idle, as all do when
 * the database restarts, is replaced at the next query. The pool reports it as an
 * `error` event, which would end the process if nobody listened.
 */
export function openPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString });
  pool.on('error', (err: Error & { code?: string }) => {
    // The code alone: the text can quote the connection's settings.
    console.warn(`[postgres] an idle connection was lost (${err.code ?? err.name})`);
  });
  return pool;
}
