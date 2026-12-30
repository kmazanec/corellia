/** How a worker finds out that a repo it holds clones of was removed, and what it does then (ADR-064). */

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { JobEngine } from '../../src/daemon/job-engine.js';
import { managedRuns } from '../../src/daemon/job-runs.js';
import { removedReposPurge } from '../../src/daemon/removed-repos.js';
import { WorkerLoop } from '../../src/daemon/worker-loop.js';
import { buildSimulatedEngine } from '../../src/dev/simulated-engine.js';
import { enqueueJob } from '../../src/substrate/pg-enqueue.js';
import { PgEventStore } from '../../src/substrate/pg-event-store.js';
import { readRemovals, removeRepo } from '../../src/substrate/pg-repo-removal.js';
import { readRepoSettings } from '../../src/substrate/pg-repo-settings.js';
import { PgWorkerLink } from '../../src/substrate/pg-worker-link.js';
import type { RemovalsOf } from '../../src/workspace/purge.js';
import { ManagedWorkspaces } from '../../src/workspace/managed-workspaces.js';
import { isolatedPool } from '../substrate/pg-schema.js';
import { startGitHost, type GitHost } from '../workspace/git-host.js';

const DB_URL = process.env['DATABASE_URL'];
const REPO = 'acme/widgets';

describe('the look for removed repos', () => {
  it('is made now and then rather than at every poll, and one that fails is logged and made again', async () => {
    let now = 0;
    const lines: string[] = [];
    const purgeRemoved = vi.fn(async () => {});
    const pass = removedReposPurge({ workspaces: { purgeRemoved }, removalsOf: async () => new Map(), log: (line) => lines.push(line), now: () => now });
    for (now of [0, 2_000, 59_999]) await pass();
    expect(purgeRemoved).toHaveBeenCalledTimes(1);

    purgeRemoved.mockRejectedValueOnce(new Error('the database is away'));
    for (now of [60_000, 62_000, 120_000]) await pass();
    expect(purgeRemoved).toHaveBeenCalledTimes(3);
    expect(lines).toEqual(['could not look for clones of removed repos: the database is away']);
  });
});

describe.skipIf(!DB_URL)('a worker whose repo is removed', () => {
  let dir: string;
  let host: GitHost;
  let savedConfig: string | undefined;
  let db: Awaited<ReturnType<typeof isolatedPool>>;
  let link: PgWorkerLink;
  let loop: WorkerLoop;
  let now: number;
  let removalsOf: RemovalsOf;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'corellia-removed-'));
    host = await startGitHost(dir);
    host.commit(REPO, { 'README.md': 'one\n', '.gitignore': '.corellia/\n' });
    savedConfig = process.env['GIT_CONFIG_GLOBAL'];
    process.env['GIT_CONFIG_GLOBAL'] = host.configPath;

    db = await isolatedPool(DB_URL!, 'removed');
    const { pool } = db;
    now = 1_000_000;
    const clock = { now: () => now };
    const log = (): void => {};
    link = new PgWorkerLink(pool, clock);
    await link.ensureSchema();
    const store = new PgEventStore(pool);
    const workspaces = new ManagedWorkspaces({ root: join(dir, 'root'), limits: { maxClones: 5, minFreeBytes: 1 }, log });
    const engine = buildSimulatedEngine({ store, stepMs: 0, sleep: async () => {} });
    const jobs: JobEngine = { engine, usesCredentials: false, bind: () => () => {}, cloneToken: async () => null };
    removalsOf = (ids) => readRemovals(pool, ids);
    loop = new WorkerLoop({
      id: 'w1',
      repos: ['*'],
      host: 'test',
      link,
      openJob: managedRuns({ jobs, store, log: store, workspaces, registered: (repo) => readRepoSettings(pool, repo) }),
      betweenJobs: removedReposPurge({ workspaces, removalsOf: (ids) => removalsOf(ids), log, ...clock }),
      store,
      stamp: store,
      log,
      ...clock,
    });
    await link.register({ id: 'w1', repos: ['*'], host: 'test' });
  });
  afterEach(async () => {
    if (savedConfig === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
    else process.env['GIT_CONFIG_GLOBAL'] = savedConfig;
    await db.drop();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const enable = () =>
    db.pool.query(
      `INSERT INTO corellia_repos (slug, github_id, org_id, enabled_by, default_branch, status, created_at, updated_at) VALUES ($1, '42', '1', 'ada', 'main', 'ready', 0, 0)`,
      [REPO],
    );
  const remove = async () => {
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN');
      expect(await removeRepo(c, { slug: REPO, githubId: '42', orgId: '1' }, 'ada', now)).toMatchObject({ outcome: 'removed' });
      await c.query('COMMIT');
    } finally {
      c.release();
    }
  };
  const run = async (id: string) => {
    const input = { id, title: id, spec: { description: 'x' }, scope: ['src'], budget: { attempts: 3, tokens: 1000, toolCalls: 10, wallClockMs: 60_000 } };
    await enqueueJob(db.pool, input, REPO, { orgId: '1', now: () => now });
    expect(await loop.tick()).toBe('ran');
    expect((await db.pool.query('SELECT state FROM corellia_jobs WHERE id = $1', [id])).rows).toEqual([{ state: 'done' }]);
  };
  const passLater = async () => {
    now += 60_000;
    expect(await loop.tick()).toBe('idle');
  };
  const cloneAt = (place: string): boolean => existsSync(join(dir, 'root', 'repos', 'acme', place, '1', '.git'));

  it('deletes its clone by itself, and keeps the one it makes when the repo is enabled again', async () => {
    await enable();
    await run('first');
    await passLater();
    expect(cloneAt('widgets@42')).toBe(true);

    await remove();
    await passLater();
    expect(cloneAt('widgets@42')).toBe(false);

    await enable();
    await run('second');
    await passLater();
    expect(cloneAt('widgets@42-1')).toBe(true);
  });

  it('keeps every clone while the registry looks empty or cannot be read, and goes on taking jobs', async () => {
    await enable();
    await run('first');
    removalsOf = async () => Promise.reject(new Error('the database is away'));
    await passLater();
    expect(cloneAt('widgets@42')).toBe(true);
    removalsOf = (ids) => readRemovals(db.pool, ids);
    await db.pool.query('DELETE FROM corellia_repos');
    await passLater();
    expect(cloneAt('widgets@42')).toBe(true);
    await enable();
    await run('second');
  });
});
