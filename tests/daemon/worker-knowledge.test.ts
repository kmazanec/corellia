/**
 * What a queue worker knows about the repo it is given (ADR-065): the first job
 * maps it, and later jobs on it reuse the map, from another clone or another
 * worker too, and never for a repo that is not the same one.
 *
 * Everything from the queue to the engine's tools is real; the model provider and
 * GitHub's REST API are scripted, and git goes to a local server.
 */

import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { JobCredentials } from '../../src/contract/credentials.js';
import type { FactoryEvent } from '../../src/contract/events.js';
import { CredentialedLink } from '../../src/credentials/credentialed-link.js';
import { buildJobEngine } from '../../src/daemon/job-engine.js';
import { managedRuns, pinnedRuns } from '../../src/daemon/job-runs.js';
import { WorkerLoop } from '../../src/daemon/worker-loop.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { knowledgeKey } from '../../src/memory/repo-key.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import { enqueueJob } from '../../src/substrate/pg-enqueue.js';
import { PgEventStore } from '../../src/substrate/pg-event-store.js';
import { PgWorkerLink } from '../../src/substrate/pg-worker-link.js';
import { ManagedWorkspaces } from '../../src/workspace/managed-workspaces.js';
import { isolatedPool } from '../substrate/pg-schema.js';
import { startGitHost, type GitHost } from '../workspace/git-host.js';
import { completion, type ModelCall } from './scripted-model.js';

const TOKEN = 'ghs_JOBSECRET';
const REPO = 'acme/widgets';
const FILES = {
  'README.md': 'widgets\n',
  '.gitignore': '.corellia/\n',
  'package.json': '{"dependencies":{"hono":"4.0.0"}}\n',
  'src/index.ts': "import { retry } from './retry.js';\nexport const app = retry;\n",
  'src/retry.ts': 'export const retry = 1;\n',
};

/** The plan for a commission whose title says to look: into the whole repo first, and to build in the round after. */
const LOOK_FIRST = { kind: 'split', children: [{ localId: 'look', type: 'investigate', title: 'See what is there', spec: {}, dependsOn: [], scope: [], budgetShare: 0.2 }] };

const MAPS: Record<string, object> = {
  architecture: { pointers: [{ path: 'src/index.ts', line: null, note: 'the entry' }], summary: 'One module and its helper.' },
  stack: { pointers: [{ path: 'package.json', line: null, note: 'version:hono@4.0.0' }], summary: 'Hono.' },
};
const DIVE = { region: 'src', facts: [{ claim: 'The app is the retry limit', anchors: [{ path: 'src/index.ts', line: 2 }], confidence: 'high' }] };

/**
 * Answers each goal by its type, at four cents a call: a map, a dive, a look round,
 * or a part of the build in `scripted-model.ts`. `looked` holds what has been planned.
 */
function answer(body: string, looked: Set<string>): Record<string, unknown> {
  const { response_format, messages } = JSON.parse(body) as { response_format?: { json_schema?: { name: string } }; messages: { content: unknown }[] };
  const told = messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  const type = /^(?:Goal type|Type):\s+([\w-]+)/m.exec(told)?.[1];
  const title = /^(?:Goal title|Goal):\s+(.*)/m.exec(told)?.[1] ?? '';
  const says = (value: unknown) => ({ choices: [{ message: { content: typeof value === 'string' ? value : JSON.stringify(value) }, finish_reason: 'stop' }] });
  const deciding = response_format?.json_schema?.name === 'decision';

  let reply = completion(body, 'true');
  if (deciding && type !== 'deliver-intent') reply = says({ kind: 'satisfy' });
  else if (deciding && title.startsWith('look') && !looked.has(title)) {
    looked.add(title);
    reply = says(LOOK_FIRST);
  } else if (response_format?.json_schema?.name !== 'verdict') {
    if (type === 'map-repo') {
      const category = title.replace('Map repo: ', '');
      reply = says({ category, confidence: 'high', status: 'provisional', ...MAPS[category] });
    }
    if (type === 'deep-dive-region') reply = says(DIVE);
    if (type === 'investigate') reply = says('There is one module.');
  }
  return { ...reply, usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.04 } };
}

let dir: string;
let host: GitHost;
let savedEnv: NodeJS.ProcessEnv;

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  savedEnv = { ...process.env };
  dir = mkdtempSync(join(tmpdir(), 'corellia-knows-'));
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

const LEARNS = ['map-repo', 'deep-dive-region'];
/** What one job did about knowing the repo. */
function learning(events: FactoryEvent[]) {
  const learned = events.flatMap((e) => (e.type === 'goal-received' && LEARNS.includes(e.goal.type) ? [e.goal] : []));
  const ids = new Set(learned.map((goal) => goal.id));
  const spent = events.reduce((usd, e) => usd + (ids.has(e.goalId) && 'usage' in e ? (e.usage?.costUsd ?? 0) : 0), 0);
  return {
    learned: learned.map((goal) => goal.title).sort(),
    spent: spent > 0,
    gates: events.flatMap((e) => (e.type === 'gate-checked' ? [{ ok: e.ok, ...(e.skipped ? { skipped: e.skipped } : {}) }] : [])),
  };
}
const MAPPED = ['Map repo: architecture', 'Map repo: stack'];
const DIVED = ['Deep-dive region src'];

describe.skipIf(!process.env['DATABASE_URL'])('a worker on a repo', () => {
  let db: Awaited<ReturnType<typeof isolatedPool>>;

  beforeEach(async () => {
    db = await isolatedPool(savedEnv['DATABASE_URL']!, 'knows');
    await new PgEventStore(db.pool).ensureSchema();
    await new PgWorkerLink(db.pool).ensureSchema();
  });
  afterEach(() => db.drop());

  /** One worker with a connection of its own to the shared log: over its own clones, or pinned to a checkout. */
  async function worker(id: string, at: { clones: string } | { checkout: string }, env: Record<string, string> = {}) {
    const store = new PgEventStore(db.pool);
    const link = new PgWorkerLink(db.pool);
    const looked = new Set<string>();
    const calls: ModelCall[] = [];
    const jobs = buildJobEngine({
      store,
      sharedStore: new InMemoryEventStore(),
      patterns: new InMemoryPatternStore(),
      host: { OPENROUTER_API_KEY: 'sk-or-HOUSE', ...env },
      workspace: null,
      gitFor: async () => null,
      modelFetch: (async (_url: unknown, init: RequestInit) => {
        calls.push({ key: '', body: String(init.body) });
        return new Response(JSON.stringify(answer(String(init.body), looked)));
      }) as typeof fetch,
      githubFetch: async () => ({ ok: true, status: 201, json: async () => ({ html_url: 'https://github.com/pull/1', number: 1 }) }) as never,
    });
    const deps = { jobs, store, log: store };
    const credentials: JobCredentials = { git: { token: TOKEN, expiresAt: Date.now() + 3_600_000 }, model: null };
    const loop = new WorkerLoop({
      id,
      repos: ['*'],
      host: id,
      link: new CredentialedLink({ link, provider: { forJob: async () => credentials, gitFor: async () => null }, recordKeySource: async () => {} }),
      openJob:
        'clones' in at
          ? managedRuns({
              ...deps,
              workspaces: new ManagedWorkspaces({ root: at.clones, limits: { maxClones: 5, minFreeBytes: 1 }, log: () => {} }),
              registered: async () => ({ githubId: null, defaultBranch: 'main', removals: 0 }),
            })
          : pinnedRuns(at.checkout, deps),
      store,
      stamp: store,
      log: () => {},
    });
    await link.register({ id, repos: ['*'], host: id });

    /** Queue one commission, run it on this worker, and return its events. */
    return async (job: string, { repo = REPO, orgId = 'org-acme', ...rest }: { repo?: string; orgId?: string; spendCeilingUsd?: number } = {}) => {
      await db.pool.query(
        `INSERT INTO corellia_repos (slug, org_id, enabled_by, default_branch, status, created_at, updated_at)
         VALUES ($1, $2, 'u1', 'main', 'ready', 0, 0) ON CONFLICT (slug) DO NOTHING`,
        [repo, orgId],
      );
      const commission = { id: job, title: job, spec: { description: 'Add it.' }, scope: [], budget: { attempts: 3, tokens: 1_000_000, toolCalls: 200, wallClockMs: 1_800_000 }, ...rest };
      const queued = await enqueueJob(db.pool, commission, repo, { orgId });
      if (!queued.ok) throw new Error(queued.message);
      calls.splice(0);
      await loop.tick();
      const { rows } = await db.pool.query<{ state: string }>('SELECT state FROM corellia_jobs WHERE id = $1', [job]);
      const events = (await store.list()).filter((e) => e.goalId === job || e.goalId.startsWith(`${job}/`));
      return { state: rows[0]!.state, events, calls: [...calls], ...learning(events) };
    };
  }

  it('maps it on the first job, and reuses the map on the next, in another clone and on another worker', async () => {
    const head = host.commit(REPO, FILES);
    const first = await (await worker('w1', { clones: join(dir, 'one') }))('look-1');
    expect(first).toMatchObject({ state: 'done', learned: MAPPED, spent: true, gates: [{ ok: false }] });
    expect(first.events.find((e) => e.type === 'knowledge-written' && e.artifact.category === 'architecture')).toMatchObject({
      artifact: { repo: REPO, generatedAtSha: head, summary: 'One module and its helper.' },
    });

    const second = await (await worker('w2', { clones: join(dir, 'two') }))('look-2');
    expect(second).toMatchObject({ state: 'done', learned: [], spent: false, gates: [{ ok: true }] });

    const cloneOf = (events: FactoryEvent[]) => events.flatMap((e) => (e.type === 'worktree-created' ? [e.path.split('/.corellia/')[0]] : []))[0];
    expect(cloneOf(first.events)).not.toBe(cloneOf(second.events));
  });

  it('reads the region a job builds in once, tells every builder there, and again only when it changed', async () => {
    host.commit(REPO, FILES);
    const run = await worker('w1', { clones: join(dir, 'one') });
    const toldTheBuilder = (calls: ModelCall[]) => calls.some(({ body }) => body.includes('"run_command"') && body.includes('The app is the retry limit'));

    const first = await run('build-1');
    expect(first).toMatchObject({ state: 'done', learned: DIVED });
    expect(toldTheBuilder(first.calls)).toBe(true);

    host.commit(REPO, { 'docs/notes.md': 'about widgets\n' });
    const elsewhere = await run('build-2');
    expect(elsewhere).toMatchObject({ state: 'done', learned: [] });
    expect(toldTheBuilder(elsewhere.calls)).toBe(true);

    host.commit(REPO, { 'src/retry.ts': 'export const retry = 2;\n' });
    expect(await run('build-3')).toMatchObject({ state: 'done', learned: DIVED });
  });

  it('does not take one org\'s map for the same directory of another\'s', async () => {
    const [ours, theirs, moved] = ['a', 'b', 'c'].map((parent) => join(dir, parent, 'widgets')) as [string, string, string];
    mkdirSync(join(ours, 'src'), { recursive: true });
    for (const [path, content] of Object.entries(FILES)) writeFileSync(join(ours, path), content);
    const git = (...args: string[]) => execFileSync('git', ['-C', ours, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-qm', 'init');
    for (const copy of [theirs, moved]) cpSync(ours, copy, { recursive: true });
    // Nothing in the checkouts tells them apart: only the log each job may read does.
    expect(new Set([ours, theirs, moved].map(knowledgeKey)).size).toBe(1);

    expect(await (await worker('w1', { checkout: ours }))('look-ours')).toMatchObject({ learned: MAPPED, spent: true });
    expect(await (await worker('w2', { checkout: theirs }))('look-theirs', { repo: 'globex/widgets', orgId: 'org-globex' })).toMatchObject({ learned: MAPPED, spent: true });
    expect(await (await worker('w3', { checkout: moved }))('look-ours-again')).toMatchObject({ learned: [], spent: false });
  });

  it('plans without a map when the operator turned that off', async () => {
    host.commit(REPO, FILES);
    const run = await (await worker('w1', { clones: join(dir, 'one') }, { CORELLIA_KNOWLEDGE: 'off' }))('look-1');
    expect(run).toMatchObject({ state: 'done', learned: [], gates: [] });
  });

  it('leaves a small budget to the work', async () => {
    host.commit(REPO, FILES);
    const run = await (await worker('w1', { clones: join(dir, 'one') }))('look-1', { spendCeilingUsd: 1 });
    expect(run).toMatchObject({ learned: [], gates: [{ ok: false, skipped: ['architecture', 'stack'] }] });
    expect(run.events.some((e) => e.type === 'pr-opened'), 'the work was reached').toBe(true);
  });
});
