/**
 * A worker with no checkout of its own (ADR-064): it takes jobs on repos it has
 * never seen, and what it learns on one it does not take to the next.
 *
 * Everything between the queue and the two networks is real, git over HTTP
 * included; the model provider and GitHub's REST API are scripted.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EventStore, FactoryEvent } from '../../src/contract/events.js';
import { JOB_LEASE_MS, type ClaimedJob, type JobRecord, type WorkerLink } from '../../src/contract/jobs.js';
import type { JobCredentials } from '../../src/contract/credentials.js';
import { CredentialedLink } from '../../src/credentials/credentialed-link.js';
import { withholdSecrets } from '../../src/daemon/host-secrets.js';
import { buildJobEngine } from '../../src/daemon/job-engine.js';
import { managedRuns, pinnedRuns, type ManagedRunDeps } from '../../src/daemon/job-runs.js';
import { WorkerLoop } from '../../src/daemon/worker-loop.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { improvementCommission } from '../../src/listener/improvement-commission.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import { enqueueJob } from '../../src/substrate/pg-enqueue.js';
import { PgEventStore } from '../../src/substrate/pg-event-store.js';
import { jobFromRow, type JobRow } from '../../src/substrate/pg-job-rows.js';
import { PgWorkerLink } from '../../src/substrate/pg-worker-link.js';
import { ManagedWorkspaces } from '../../src/workspace/managed-workspaces.js';
import { startGitHost, type GitHost } from '../workspace/git-host.js';
import { isolatedPool } from '../substrate/pg-schema.js';
import { heldJob } from './held-job.js';
import { scriptedModel, type ModelCall } from './scripted-model.js';

const TOKEN = 'ghs_JOBSECRET';
const MODEL_KEY = 'sk-or-HOUSESECRET';

let dir: string;
let root: string;
let host: GitHost;
let savedEnv: NodeJS.ProcessEnv;

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  savedEnv = { ...process.env };
  dir = mkdtempSync(join(tmpdir(), 'corellia-managed-'));
  root = join(dir, 'root');
  host = await startGitHost(dir);
  host.token = TOKEN;
  process.env['GIT_CONFIG_GLOBAL'] = host.configPath;
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

type Stores = { store: EventStore; log: ManagedRunDeps['log'] };

/** A managed worker's parts over the given stores; its jobs come with a token of their own and the worker's model key. */
function managedWorker(
  { store, log }: Stores,
  defaultBranches: Record<string, string>,
  worker = { id: 'w1', root, githubDown: false },
  githubIds: Record<string, string> = {},
) {
  process.env['OPENROUTER_API_KEY'] = MODEL_KEY;
  const calls: ModelCall[] = [];
  const pulls: Array<{ url: string; auth: string; body: Record<string, unknown> }> = [];
  const lines: string[] = [];
  const jobs = buildJobEngine({
    store,
    patterns: new InMemoryPatternStore(),
    host: withholdSecrets(),
    workspace: null,
    gitFor: async () => null,
    modelFetch: scriptedModel(calls, 'true'),
    githubFetch: async (url, init) => {
      if (worker.githubDown) throw new Error('connect ECONNREFUSED');
      pulls.push({ url, auth: (init.headers as Record<string, string>)['Authorization']!, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return { ok: true, status: 201, json: async () => ({ html_url: `https://github.com/pull/${pulls.length}`, number: pulls.length }) } as never;
    },
  });
  const deps: ManagedRunDeps = {
    jobs,
    store,
    log,
    workspaces: new ManagedWorkspaces({ root: worker.root, limits: { maxClones: 5, minFreeBytes: 1 }, log: (line) => lines.push(line) }),
    registered: async (repo) => (repo in defaultBranches ? { githubId: githubIds[repo] ?? null, defaultBranch: defaultBranches[repo]!, removals: 0 } : null),
  };
  const credentials = async (): Promise<JobCredentials> => ({ git: { token: TOKEN, expiresAt: Date.now() + 3_600_000 }, model: null });
  const loopOn = (link: WorkerLink, stamp?: PgEventStore) =>
    new WorkerLoop({
      id: worker.id,
      repos: ['*'],
      host: 'test',
      link: new CredentialedLink({ link, provider: { forJob: credentials, gitFor: async () => null }, recordKeySource: async () => {} }),
      openJob: managedRuns(deps),
      store,
      ...(stamp ? { stamp } : {}),
      log: (line) => lines.push(line),
    });
  return { deps, calls, pulls, lines, loopOn };
}

const commission = (id: string, description: string) => ({
  id,
  title: 'Add a feature',
  spec: { description },
  scope: ['src/'],
  budget: { attempts: 3, tokens: 1_000_000, toolCalls: 200, wallClockMs: 120_000 },
});

it('clones a repo it has never seen and opens a PR on a job branch, against the registered default branch', async () => {
  const repo = 'acme/widgets';
  const base = host.commit(repo, { 'README.md': 'widgets\n', '.gitignore': '.corellia/\n' }, 'trunk');
  const store = new InMemoryEventStore();
  const { pulls, calls, lines, loopOn } = managedWorker({ store, log: { scopeReads: () => {} } }, { [repo]: 'trunk' });
  const queue = new MemoryJobQueue();
  queue.registerRepo(repo, { orgId: 'org-1', status: 'ready' });
  await queue.register({ id: 'w1', repos: ['*'], host: 'test' });
  await queue.enqueue(commission('job-1', 'Add it.'), repo);
  await loopOn(queue).tick();

  const job = await queue.get('job-1');
  expect(job, lines.join('\n')).toMatchObject({ state: 'done' });
  const branch = host.git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/tree/');
  expect(host.git(repo, 'show', `${branch}:src/feature.ts`)).toBe('export const x = 1;');
  expect(host.git(repo, 'merge-base', branch, 'trunk')).toBe(base);
  expect(host.git(repo, 'rev-parse', 'trunk')).toBe(base);
  expect(pulls).toMatchObject([{ url: `https://api.github.com/repos/${repo}/pulls`, auth: `Bearer ${TOKEN}`, body: { base: 'trunk', head: branch } }]);

  const readable = { log: await store.list(), job, lines, transcripts: calls.map((c) => c.body) };
  for (const secret of [TOKEN, MODEL_KEY]) {
    expect(JSON.stringify(readable).includes(secret)).toBe(false);
    expect(() => execFileSync('grep', ['-rq', secret, root])).toThrow();
  }
});

describe('a job whose worker was lost before it could say how it went', () => {
  const repo = 'acme/widgets';

  /** Run the job on one worker that never reports back, then have the queue hand it to another with its own clones. */
  async function runTwice(firstWorker: { githubDown: boolean }) {
    host.commit(repo, { 'README.md': 'widgets\n', '.gitignore': '.corellia/\n' });
    const stores = { store: new InMemoryEventStore(), log: { scopeReads: () => {} } };
    let now = Date.now();
    const queue = new MemoryJobQueue({ now: () => now });
    queue.registerRepo(repo, { orgId: 'org-1', status: 'ready' });
    await queue.enqueue(commission('job-1', 'Add it.'), repo);

    const lost = managedWorker(stores, { [repo]: 'main' }, { id: 'lost', root: join(dir, 'lost'), ...firstWorker });
    await queue.register({ id: 'lost', repos: ['*'], host: 'test' });
    const claimed = (await queue.claim('lost', ['*']))!;
    const run = await managedRuns(lost.deps)({ ...claimed, credentials: { git: { token: TOKEN, expiresAt: now + 3_600_000 }, model: null } }, heldJob());
    await run.listener.commission(claimed.job.input);
    await run.release();

    now += JOB_LEASE_MS + 1;
    const next = managedWorker(stores, { [repo]: 'main' }, { id: 'next', root: join(dir, 'next'), githubDown: false });
    await queue.register({ id: 'next', repos: ['*'], host: 'test' });
    await next.loopOn(queue).tick();
    const branches = host.git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/tree/').split('\n');
    return { job: (await queue.get('job-1'))!, branches, lost, next };
  }

  it('is delivered by the next worker on a branch of its own, beside the one already pushed', async () => {
    const { job, branches, next } = await runTwice({ githubDown: true });
    expect(job, next.lines.join('\n')).toMatchObject({ state: 'done', attempts: 2 });
    expect(branches).toHaveLength(2);
    expect(branches[1]).toBe(`${branches[0]}-2`);
    expect(next.pulls).toMatchObject([{ body: { head: branches[1] } }]);
  });

  it('is not run again when its pull request is open: the operator is pointed at that one', async () => {
    const { job, branches, lost, next } = await runTwice({ githubDown: false });
    expect(lost.pulls).toHaveLength(1);
    expect(job).toMatchObject({ state: 'blocked', detail: expect.stringContaining('opened https://github.com/pull/1') as string });
    expect(next.calls).toEqual([]);
    expect(next.pulls).toEqual([]);
    expect(branches).toHaveLength(1);
  });
});

it('blocks a job on a repo that has left the registry, and one with no access to clone', async () => {
  const store = new InMemoryEventStore();
  const { loopOn } = managedWorker({ store, log: { scopeReads: () => {} } }, { 'acme/closed': 'main' });
  host.commit('acme/closed', { 'README.md': 'closed\n' });
  host.token = 'ghs_ANOTHER';
  const queue = new MemoryJobQueue();
  await queue.register({ id: 'w1', repos: ['*'], host: 'test' });
  for (const repo of ['acme/gone', 'acme/closed']) {
    queue.registerRepo(repo, { orgId: 'org-1', status: 'ready' });
    await queue.enqueue(commission(repo.replace('/', '-'), 'Add it.'), repo);
  }
  const loop = loopOn(queue);
  await loop.tick();
  await loop.tick();
  expect(await queue.get('acme-gone')).toMatchObject({ state: 'blocked', detail: expect.stringContaining('is not registered') as string });
  expect(await queue.get('acme-closed')).toMatchObject({ state: 'blocked', detail: expect.stringContaining('its token was turned down') as string });
});

it('does not run a job on another repo that took the name after it was claimed', async () => {
  const repo = 'acme/widgets';
  host.commit(repo, { 'README.md': 'another repo\n' });
  const store = new InMemoryEventStore();
  const { calls, loopOn } = managedWorker({ store, log: { scopeReads: () => {} } }, { [repo]: 'main' }, undefined, { [repo]: '2' });
  const queue = new MemoryJobQueue();
  queue.registerRepo(repo, { orgId: 'org-1', status: 'ready', githubId: '1' });
  await queue.register({ id: 'w1', repos: ['*'], host: 'test' });
  await queue.enqueue(commission('job-1', 'Add it.'), repo);
  await loopOn(queue).tick();
  expect(await queue.get('job-1')).toMatchObject({ state: 'blocked', detail: expect.stringContaining('is now another repo') as string });
  expect(calls).toEqual([]);
  expect(existsSync(root)).toBe(false);
});

describe.skipIf(!process.env['DATABASE_URL'])('what one repo\'s jobs leave behind', () => {
  const MARK = 'the-marmalade-protocol';
  let db: Awaited<ReturnType<typeof isolatedPool>>;
  let store: PgEventStore;
  let link: PgWorkerLink;

  beforeEach(async () => {
    db = await isolatedPool(savedEnv['DATABASE_URL']!, 'managed');
    store = new PgEventStore(db.pool);
    link = new PgWorkerLink(db.pool);
    await store.ensureSchema();
    await link.ensureSchema();
  });
  afterEach(() => db.drop());

  const queued = async (id: string, repo: string, orgId: string | null): Promise<JobRecord> => {
    await db.pool.query(
      `INSERT INTO corellia_repos (slug, org_id, enabled_by, default_branch, status, created_at, updated_at)
       VALUES ($1, $2, 'u1', 'main', 'ready', 0, 0) ON CONFLICT (slug) DO NOTHING`,
      [repo, orgId ?? 'org-none'],
    );
    const result = await enqueueJob(db.pool, commission(id, 'Add it.'), repo, orgId === null ? {} : { orgId });
    if (!result.ok) throw new Error(result.message);
    return result.job;
  };

  const stateOf = async (id: string): Promise<string> =>
    (await db.pool.query<{ state: string }>('SELECT state FROM corellia_jobs WHERE id = $1', [id])).rows[0]!.state;

  it('reaches the model again where it was learned, and never on another org\'s repo', async () => {
    const { calls, lines, loopOn } = managedWorker({ store, log: store }, { 'acme/a': 'main', 'acme/c': 'main', 'zeta/b': 'main' });
    for (const repo of ['acme/a', 'acme/c', 'zeta/b']) host.commit(repo, { 'README.md': `${repo}\n`, '.gitignore': '.corellia/\n' });
    await link.register({ id: 'w1', repos: ['*'], host: 'test' });
    const loop = loopOn(link, store);
    /** Run one job, and say whether the model was told of the mark. */
    const told = async (id: string, repo: string, orgId: string): Promise<boolean> => {
      await queued(id, repo, orgId);
      await loop.tick();
      expect(await stateOf(id), lines.join('\n')).toBe('done');
      return calls.splice(0).some((call) => call.body.includes(MARK));
    };
    // What a job on acme/a learned, for the goals every later job here has too.
    const lesson = (layer: 'project' | 'global'): FactoryEvent => ({
      type: 'memory-written',
      at: 1,
      goalId: 'learned-from',
      pointer: { id: `m-${layer}`, content: `The retry limit follows ${MARK}`, layer, provenance: 'trusted' },
    });
    store.setContext({ jobId: (await queued('job-a', 'acme/a', 'org-a')).id, workerId: 'w1' });
    await store.append(lesson('project'));
    store.setContext(null);
    await loop.tick();
    calls.splice(0);

    expect(await told('job-a2', 'acme/a', 'org-a')).toBe(true);
    expect(await told('job-c', 'acme/c', 'org-a')).toBe(false);
    expect(await told('job-b', 'zeta/b', 'org-b')).toBe(false);

    // A lesson for every repo is for every org's too. Only the factory's own jobs write one.
    await store.append(lesson('global'));
    expect(await told('job-c2', 'acme/c', 'org-a')).toBe(true);
    expect(await told('job-b2', 'zeta/b', 'org-b')).toBe(true);
  });

  /** Open a job, use the stores as its run would, and let go. */
  const during = async <T>(open: ReturnType<typeof managedRuns>, job: JobRecord, use: () => Promise<T>): Promise<T> => {
    store.setContext({ jobId: job.id, workerId: 'w1' });
    const claimed: ClaimedJob = { job, resume: null, credentials: { git: { token: TOKEN, expiresAt: Date.now() + 3_600_000 }, model: null } };
    const run = await open(claimed, heldJob());
    try {
      return await use();
    } finally {
      await run.release();
      store.setContext(null);
    }
  };
  const event = (goalId: string): FactoryEvent => ({ type: 'resumed', at: 1, goalId, answer: MARK });

  it('stays in the log of its own repo', async () => {
    const { deps } = managedWorker({ store, log: store }, { 'acme/a': 'main', 'acme/c': 'main', 'zeta/b': 'main' });
    for (const repo of ['acme/a', 'acme/c', 'zeta/b']) host.commit(repo, { 'README.md': `${repo}\n` });
    const open = managedRuns(deps);
    const seen = async () => (await store.list()).length;
    await store.append(event('a daemon run, on who knows what repo'));

    const [a, again, sameOrg, otherOrg] = [
      await queued('a', 'acme/a', 'org-a'),
      await queued('a2', 'acme/a', 'org-a'),
      await queued('c', 'acme/c', 'org-a'),
      await queued('b', 'zeta/b', 'org-b'),
    ];
    await during(open, a, async () => {
      expect(await seen()).toBe(0);
      await store.append(event('a'));
    });
    expect(await during(open, again, seen)).toBe(1);
    expect(await during(open, sameOrg, seen)).toBe(0);
    expect(await during(open, otherOrg, seen)).toBe(0);

    // Between jobs the log is whole again, for the worker's own use.
    expect(await store.list()).toHaveLength(2);
  });

  it('is memory an improvement job reads before it adds to it', async () => {
    const { deps } = managedWorker({ store, log: store }, { 'acme/a': 'main', 'acme/factory': 'main' });
    host.commit('acme/factory', { 'README.md': 'the factory\n' });
    const failed = await queued('failed', 'acme/a', 'org-a');
    store.setContext({ jobId: failed.id, workerId: 'w1' });
    await store.append({ type: 'memory-written', at: 1, goalId: 'failed', pointer: { id: 'm', content: MARK, layer: 'project', namespace: 'acme/a', provenance: 'provisional' } });
    await store.append(event('failed'));
    store.setContext(null);

    await queued('its-own-work', 'acme/factory', 'org-a');
    await link.setEnvelope('acme/factory', { limitUsd: 5, periodMs: null });
    const answers = await improvementCommission(store, 'improve-failed', { id: failed.id, repo: failed.repo }, ['it broke']);
    expect(await link.mintImprovement(failed, answers, 'acme/factory')).toBe('queued');
    const { rows } = await db.pool.query<JobRow>(`SELECT * FROM corellia_jobs WHERE id = 'improve-failed'`);
    expect(await during(managedRuns(deps), jobFromRow(rows[0]!), async () => (await store.list()).map((e) => e.type))).toEqual(['memory-written']);
  });

  it('is memory a job reads by what it is about, whoever settled it', async () => {
    const memory = (id: string, layer: 'project' | 'type', namespace: string): FactoryEvent => ({
      type: 'memory-written', at: 1, goalId: 'g', pointer: { id, content: MARK, layer, namespace, provenance: 'provisional' },
    });
    const retired = (memoryId: string): FactoryEvent => ({ type: 'memory-evicted', at: 2, goalId: 'operator', memoryId, reason: 'consolidated' });
    for (const event of [memory('a', 'project', 'Acme/A'), memory('b', 'project', 'zeta/b'), memory('t', 'type', 'implement'), retired('a'), retired('b')]) {
      await store.append(event);
    }
    await store.append(event('a daemon run'));

    store.scopeReads({ repo: 'acme/a', repoId: null, orgId: null, unstamped: false });
    expect((await store.list()).map((e) => ('pointer' in e ? e.pointer.id : 'memoryId' in e ? `-${e.memoryId}` : e.type))).toEqual(['a', 't', '-a']);
  });

  it('is kept from the next repo by a pinned worker serving several too, and unstamped runs from an org\'s job', async () => {
    const { deps } = managedWorker({ store, log: store }, {});
    const open = pinnedRuns(dir, deps);
    await store.append(event('a daemon run'));
    await during(open, await queued('a', 'acme/a', null), () => store.append(event('a')));
    const count = async (): Promise<number> => (await store.list()).length;
    expect(await during(open, await queued('a2', 'acme/a', null), count)).toBe(2);
    expect(await during(open, await queued('c', 'acme/c', null), count)).toBe(1);
    expect(await during(open, await queued('b', 'zeta/b', 'org-b'), count)).toBe(0);
    expect(existsSync(root)).toBe(false);
  });
});
