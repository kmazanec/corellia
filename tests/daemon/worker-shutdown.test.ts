/**
 * The worker as its own process, stopped in the middle of a job (ADR-026,
 * ADR-064): what it was building stays in the clone it was building in. And it
 * is only stopped when told to be, not by its database going away for a moment.
 * Needs DATABASE_URL; skipped without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { enqueueJob } from '../../src/substrate/pg-enqueue.js';
import { PgEventStore } from '../../src/substrate/pg-event-store.js';
import { PgWorkerLink } from '../../src/substrate/pg-worker-link.js';
import { isolatedPool } from '../substrate/pg-schema.js';
import { startGitHost, type GitHost } from '../workspace/git-host.js';

const FACTORY_ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const REPO = 'acme/widgets';
const TOKEN = 'ghp_OPERATORSECRET';
const url = process.env['DATABASE_URL'];

describe.skipIf(!url)('a worker with clones of its own, on SIGTERM', () => {
  let dir: string;
  let host: GitHost;
  let db: Awaited<ReturnType<typeof isolatedPool>>;
  let worker: ChildProcess | undefined;
  /** A model provider that takes requests and never answers. */
  let model: Server;
  let asked: Promise<unknown>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'corellia-shutdown-'));
    host = await startGitHost(dir);
    host.token = TOKEN;
    host.commit(REPO, { 'README.md': 'widgets\n', '.gitignore': '.corellia/\n' });
    model = createServer(() => {});
    asked = once(model, 'request');
    await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
    db = await isolatedPool(url!, 'shutdown');
    await new PgEventStore(db.pool).ensureSchema();
    await new PgWorkerLink(db.pool).ensureSchema();
    await db.pool.query(
      `INSERT INTO corellia_repos (slug, org_id, enabled_by, default_branch, status, created_at, updated_at)
       VALUES ($1, 'org-1', 'u1', 'main', 'ready', 0, 0)`,
      [REPO],
    );
    const budget = { attempts: 2, tokens: 100_000, toolCalls: 50, wallClockMs: 600_000 };
    await enqueueJob(db.pool, { id: 'job-1', title: 'Add a feature', spec: { description: 'Add it.' }, scope: ['src/'], budget }, REPO);
  });

  afterEach(async () => {
    if (worker && worker.exitCode === null) worker.kill('SIGKILL');
    model.closeAllConnections();
    model.close();
    await host.close();
    await db.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Start the worker's own entry point; `stop` sends it SIGTERM and gives its exit code and all it printed. */
  async function startWorker() {
    const schema = (await db.pool.query<{ s: string }>('SELECT current_schema() AS s')).rows[0]!.s;
    const endpoint = { baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1` };
    const child = spawn(process.execPath, ['node_modules/.bin/tsx', 'src/daemon/worker.ts'], {
      cwd: FACTORY_ROOT,
      env: {
        PATH: process.env['PATH'],
        HOME: dir,
        DATABASE_URL: `${url}?application_name=${schema}&options=${encodeURIComponent(`-c search_path=${schema}`)}`,
        GIT_CONFIG_GLOBAL: host.configPath,
        GITHUB_TOKEN: TOKEN,
        OPENROUTER_API_KEY: 'sk-or-UNUSED',
        CORELLIA_MODELS_JSON: JSON.stringify([{ id: 'stub', capability: 10, context: 200_000, toolCalling: 'strong', endpoint }]),
        CORELLIA_MODEL_LOW: 'stub',
        CORELLIA_MODEL_MID: 'stub',
        CORELLIA_MODEL_HIGH: 'stub',
        CORELLIA_WORKSPACE_ROOT: join(dir, 'root'),
        CORELLIA_WORKSPACE_MIN_FREE_GB: '0.001',
        CORELLIA_WORKER_ORGS: 'acme',
        CORELLIA_WORKER_POLL_MS: '50',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    worker = child;
    let printed = '';
    child.stdout.on('data', (chunk) => (printed += String(chunk)));
    child.stderr.on('data', (chunk) => (printed += String(chunk)));
    const exited = once(child, 'exit') as Promise<[number | null]>;
    void exited.then(([code]) => code !== 0 && console.error(printed));
    return {
      exited,
      /** Cut every connection the worker has to the database, as a database restart does. */
      async loseDatabase() {
        await db.pool.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [schema]);
      },
      async stop() {
        child.kill('SIGTERM');
        return { code: (await exited)[0], printed };
      },
    };
  }

  const job = async () => (await db.pool.query('SELECT state, attempts, detail FROM corellia_jobs')).rows[0] as Record<string, unknown>;

  it('preserves the worktree in the job\'s own clone', async () => {
    const { stop, exited } = await startWorker();
    await Promise.race([asked, exited]);
    const { code, printed } = await stop();
    expect(code, printed).toBe(0);
    expect(await job()).toMatchObject({ state: 'interrupted', detail: 'worker shut down; worktree preserved' });
    const [kept] = await new PgEventStore(db.pool).list({ type: 'worktree-preserved' });
    expect(kept).toMatchObject({ goalId: 'job-1' });
    const { path } = kept as { path: string };
    expect(path.startsWith(join(dir, 'root', 'repos', 'acme', 'widgets', '1', '.corellia', 'worktrees'))).toBe(true);
    expect(existsSync(join(path, 'README.md'))).toBe(true);
    expect(printed).not.toContain('SECRET');
  });

  it('goes on through a database restart while a clone is being made', async () => {
    host.stalled = true;
    const { stop, loseDatabase, exited } = await startWorker();
    while (host.requests === 0) await new Promise((r) => setTimeout(r, 20));
    await loseDatabase();
    const died = await Promise.race([exited.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 500))]);
    expect(died).toBe(false);
    expect((await stop()).code).toBe(0);
    expect(await job()).toMatchObject({ state: 'queued', attempts: 0 });
  });

  it('gives the job back to the queue when its clone is still being made', async () => {
    host.stalled = true;
    const { stop } = await startWorker();
    while (host.requests === 0) await new Promise((r) => setTimeout(r, 20));
    const { code, printed } = await stop();
    expect(code, printed).toBe(0);
    expect(await job()).toMatchObject({ state: 'queued', attempts: 0, detail: 'the worker shut down before the job started' });
  });
});
