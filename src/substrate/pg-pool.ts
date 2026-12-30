/** Opens the Postgres pools the factory's long-lived processes run on. */

import pg from 'pg';

/**
 * A pool that outlives its connections. One that drops, as all do when the
 * database restarts, is replaced at the next query, and the query it was serving
 * fails like any other. The loss is also an `error` event, on the pool for an
 * idle connection and on the client for one in use, and either would end the
 * process if nobody listened.
 */
export function openPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString });
  pool.on('error', (err: Error & { code?: string }) => {
    // The code alone: the text can quote the connection's settings.
    console.warn(`[postgres] an idle connection was lost (${err.code ?? err.name})`);
  });
  pool.on('connect', (client) => client.on('error', () => {}));
  return pool;
}
