/**
 * A throwaway Postgres schema for one suite. Tables land in it through the
 * pool's search_path, so suites running side by side never see each other's rows.
 */

import pg from 'pg';

export async function isolatedPool(url: string, label: string): Promise<{ pool: pg.Pool; drop: () => Promise<void> }> {
  const schema = `t_${label}_${process.pid}_${Date.now().toString(36)}`;
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  return {
    pool,
    drop: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}
