/** Requires a live Postgres (DATABASE_URL); the suite is skipped without one. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';

import { ensureControlPlaneSchema } from '../../src/substrate/control-plane-schema.js';
import { readRepoSettings } from '../../src/substrate/pg-repo-settings.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];

describe.skipIf(!DB_URL)('readRepoSettings', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'reposettings'));
    await ensureControlPlaneSchema(pool);
    await pool.query(
      `INSERT INTO corellia_repos (slug, org_id, enabled_by, default_branch, status, created_at, updated_at) VALUES ('Acme/Widgets', '1', 'ada', 'main', 'ready', 1, 1)`,
    );
  });
  afterAll(async () => {
    await drop?.();
  });

  it('finds a repo however its name is spelled, with nothing declared until an admin declares it', async () => {
    const settings = await readRepoSettings(pool, 'acme/widgets');
    expect(settings).toEqual({
      slug: 'Acme/Widgets',
      orgId: '1',
      status: 'ready',
      githubId: null,
      defaultBranch: 'main',
      ceilingUsd: null,
      declaredScripts: {},
      declaredCaptures: {},
      followPullRequests: true,
      lastError: null,
      removals: 0,
    });
    expect(await readRepoSettings(pool, 'acme/other')).toBeNull();
  });

  it('reads what was declared', async () => {
    const declared = { test: 'npm-script:test' };
    await pool.query('UPDATE corellia_repos SET declared_scripts = $1, ceiling_usd = 4.5', [declared]);
    expect(await readRepoSettings(pool, 'Acme/Widgets')).toMatchObject({ declaredScripts: declared, ceilingUsd: 4.5 });
  });
});
