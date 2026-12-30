/**
 * One worker, jobs of different owners (ADR-053): each runs on its own keys and
 * token from claim to finish, and none of them shows up anywhere it could be
 * read back.
 *
 * Everything between the queue and the two networks is real: the worker loop,
 * the listener, the engine, its tools and child processes. The model provider
 * and GitHub's REST API are scripted; `https://github.com/` is rewritten to a
 * local bare repo in the checkout's git config.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CredentialProvider, JobCredentials } from '../../src/contract/credentials.js';
import type { JobRecord } from '../../src/contract/jobs.js';
import { CredentialedLink } from '../../src/credentials/credentialed-link.js';
import { withholdSecrets } from '../../src/daemon/host-secrets.js';
import { buildJobEngine } from '../../src/daemon/job-engine.js';
import { WorkerLoop } from '../../src/daemon/worker-loop.js';
import type { SandboxConfig } from '../../src/engine/assembly.js';
import type { JobBinding } from '../../src/engine/options.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { Listener } from '../../src/listener/listener.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';

const REPO = 'acme/widgets';
const ORG_KEY = 'sk-or-ORGSECRET';
const HOUSE_KEY = 'sk-or-HOUSESECRET';
const JOB_TOKEN = 'ghs_JOBSECRET';
const HOUSE_TOKEN = 'ghp_HOUSESECRET';
const SECRETS = [ORG_KEY, HOUSE_KEY, JOB_TOKEN, HOUSE_TOKEN];
const HOST = { OPENROUTER_API_KEY: HOUSE_KEY, GITHUB_TOKEN: HOUSE_TOKEN };

const onOrgKey: JobCredentials = {
  git: { token: JOB_TOKEN, expiresAt: Date.now() + 3_600_000 },
  model: { source: 'org', keyId: 'k1', env: { OPENROUTER_API_KEY: ORG_KEY } },
};
const onHouseKey: JobCredentials = {
  git: onOrgKey.git,
  model: { source: 'house', keyId: null, env: { OPENROUTER_API_KEY: HOUSE_KEY } },
};
const onHost: JobCredentials = { git: null, model: null };

let dir: string;
let checkout: string;
let bare: string;
let savedEnv: NodeJS.ProcessEnv;

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  savedEnv = { ...process.env };
  dir = mkdtempSync(join(tmpdir(), 'corellia-jobcreds-'));
  checkout = join(dir, 'checkout');
  bare = join(dir, 'bare');
  execFileSync('git', ['init', '-q', '-b', 'main', checkout]);
  git(checkout, 'config', 'user.email', 'test@example.com');
  git(checkout, 'config', 'user.name', 'Test');
  writeFileSync(join(checkout, 'README.md'), '# widgets\n');
  writeFileSync(join(checkout, '.gitignore'), '.corellia/\n');
  git(checkout, 'add', '.');
  git(checkout, 'commit', '-qm', 'init');
  git(dir, 'clone', '-q', '--bare', checkout, bare);
  git(checkout, 'remote', 'add', 'origin', `https://github.com/${REPO}.git`);
  git(checkout, 'config', `url.${bare}.pushInsteadOf`, `https://github.com/${REPO}.git`);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  rmSync(dir, { recursive: true, force: true });
});

interface ModelCall {
  key: string;
  body: string;
}

/** A provider that builds one file, dumps its shell's environment, pushes, and opens a PR. */
function scriptedModel(calls: ModelCall[]): typeof fetch {
  return (async (_url: unknown, init: RequestInit) => {
    const body = String(init.body);
    calls.push({ key: (init.headers as Record<string, string>)['Authorization'] ?? '', body });
    return new Response(JSON.stringify({ choices: [{ message: reply(body), finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  }) as typeof fetch;
}

function reply(body: string): Record<string, unknown> {
  const request = JSON.parse(body) as {
    messages: Array<{ role: string }>;
    tools?: Array<{ function: { name: string } }>;
    response_format?: { json_schema?: { name: string } };
  };
  const schema = request.response_format?.json_schema?.name;
  const tools = (request.tools ?? []).map((t) => t.function.name);
  const turn = request.messages.filter((m) => m.role === 'tool').length;
  if (tools.includes('push_branch')) {
    return [call('push_branch'), call('open_pr', { title: 'Add a feature', body: 'It adds a feature.' })][turn] ?? { content: 'Opened the PR.' };
  }
  if (tools.includes('run_command')) {
    return (
      [call('run_command', { command: `env > ${join(dir, 'child-env')}` }), call('write_file', { path: 'src/feature.ts', content: 'export const x = 1;\n' })][turn] ?? {
        content: '```src/feature.ts\nexport const x = 1;\n```',
      }
    );
  }
  if (schema === 'decision') return { content: JSON.stringify({ kind: 'split', children: CHILDREN }) };
  if (schema === 'verdict') return { content: JSON.stringify({ pass: true, findings: [] }) };
  return { content: 'ok' };
}

const CHILDREN = [
  { localId: 'build', type: 'implement', title: 'Add the feature', spec: {}, dependsOn: [], scope: ['src/'], budgetShare: 0.6 },
  { localId: 'ship', type: 'open-pr', title: 'Open the PR', spec: {}, dependsOn: ['build'], scope: ['src/'], budgetShare: 0.4 },
];

function call(name: string, args: Record<string, unknown> = {}): Record<string, unknown> {
  return { content: null, tool_calls: [{ id: `c-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
}

/** The scripted model until a leaf starts working, then a provider that turns the key down. */
function refusingFrom(step: 'start' | 'build', status: number, message: string, calls: ModelCall[]): typeof fetch {
  const model = scriptedModel(calls);
  return (async (url: string, init: RequestInit) => {
    const answer = await model(url, init);
    const refuses = step === 'start' || String(init.body).includes('"run_command"');
    return refuses ? new Response(JSON.stringify({ error: { message } }), { status }) : answer;
  }) as typeof fetch;
}

/** One worker started on `host`, whose jobs come with `credentialsOf` them. */
async function startWorker(opts: { credentialsOf: (jobId: string) => JobCredentials; modelFetch: typeof fetch; host?: Record<string, string> }) {
  Object.assign(process.env, opts.host ?? HOST);
  const host = withholdSecrets();
  const store = new InMemoryEventStore();
  const queue = new MemoryJobQueue();
  const githubAuth: string[] = [];
  const provider: CredentialProvider = { forJob: async (job) => opts.credentialsOf(job.id), gitFor: async () => null };
  const workspace = { repoRoot: checkout };
  const jobs = buildJobEngine({
    store,
    sharedStore: new InMemoryEventStore(),
    patterns: new InMemoryPatternStore(),
    host,
    workspace,
    gitFor: provider.gitFor,
    modelFetch: opts.modelFetch,
    githubFetch: async (_url, init) => {
      githubAuth.push(String((init.headers as Record<string, string>)['Authorization']));
      return { ok: true, status: 201, json: async () => ({ html_url: `https://github.com/${REPO}/pull/1`, number: 1 }) } as never;
    },
  });
  const lines: string[] = [];
  const loop = new WorkerLoop({
    id: 'w1',
    repos: [REPO],
    host: 'test',
    link: new CredentialedLink({ link: queue, provider, recordKeySource: async () => {} }),
    listener: new Listener({ engine: jobs.engine, store, repoRoot: checkout }),
    store,
    bindJob: (claimed) => jobs.bind(claimed, workspace),
    log: (line) => lines.push(line),
  });
  await queue.register({ id: 'w1', repos: [REPO], host: 'test' });

  /** Queue one job, run it, and return its record. */
  const run = async (id: string) => {
    await queue.enqueue(
      {
        id,
        title: 'Add a feature',
        spec: { description: 'Add a feature.' },
        scope: ['src/'],
        budget: { attempts: 3, tokens: 1_000_000, toolCalls: 200, wallClockMs: 120_000 },
      },
      REPO,
    );
    await loop.tick();
    return (await queue.get(id))!;
  };
  return { run, store, githubAuth, lines };
}

const keysUsed = (calls: ModelCall[]): string[] => [...new Set(calls.map((c) => c.key))];

function expectNoSecretIn(places: Record<string, string>): void {
  for (const [place, text] of Object.entries(places)) {
    for (const secret of SECRETS) expect(text.includes(secret), `${secret} in ${place}`).toBe(false);
  }
}

describe('what a job runs on', () => {
  it.each([
    ["its org's key and its repo's token", onOrgKey, ORG_KEY, JOB_TOKEN],
    ["the worker's own when it brings none", onHost, HOUSE_KEY, HOUSE_TOKEN],
  ])('is %s, and no secret can be read back', async (_name, credentials, key, token) => {
    const calls: ModelCall[] = [];
    const { run, store, githubAuth, lines } = await startWorker({ credentialsOf: () => credentials, modelFetch: scriptedModel(calls) });
    const job = await run('job-1');

    expect(job.state).toBe('done');
    expect(git(bare, 'branch', '--list', 'tree/*')).toContain('tree/job-1');
    expect(keysUsed(calls)).toEqual([`Bearer ${key}`]);
    expect(new Set(githubAuth)).toEqual(new Set([`Bearer ${token}`]));

    const childEnv = readFileSync(join(dir, 'child-env'), 'utf8');
    expect(childEnv).toContain('PATH=');
    expectNoSecretIn({
      'the event log': JSON.stringify(await store.list()),
      'the job record': JSON.stringify(job),
      'the transcript': calls.map((c) => c.body).join('\n'),
      'a child process environment': childEnv,
      'the worker process environment': JSON.stringify(process.env),
      'the worker log': lines.join('\n'),
    });
  });

  it('changes with each job the worker claims', async () => {
    const calls: ModelCall[] = [];
    const { run } = await startWorker({
      credentialsOf: (id) => (id === 'job-org' ? onOrgKey : onHouseKey),
      modelFetch: scriptedModel(calls),
    });
    await run('job-org');
    expect(keysUsed(calls.splice(0))).toEqual([`Bearer ${ORG_KEY}`]);
    await run('job-house');
    expect(keysUsed(calls)).toEqual([`Bearer ${HOUSE_KEY}`]);
  });

  it('must be something: with no key at all the job is blocked, saying which to set', async () => {
    const { run } = await startWorker({ credentialsOf: () => onHost, modelFetch: scriptedModel([]), host: {} });
    expect(await run('job-1')).toMatchObject({ state: 'blocked', detail: expect.stringContaining('OPENROUTER_API_KEY') as string });
  });
});

const SETTINGS = { CORELLIA_ASSET_HOSTS: 'cdn.example.com', CORELLIA_EMBEDDINGS_MODEL: 'embed-1' };

/** What the engine is given for a job with these credentials, on a worker with these settings. */
function bindingOf(credentials: JobCredentials, settings: Record<string, string>): JobBinding {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  Object.assign(process.env, HOST, settings);
  const jobs = buildJobEngine({
    store: new InMemoryEventStore(),
    patterns: new InMemoryPatternStore(),
    host: withholdSecrets(),
    workspace: { repoRoot: checkout },
    gitFor: async () => null,
  });
  const bindJob = vi.spyOn(jobs.engine, 'bindJob');
  jobs.bind({ job: { id: 'job-1', repo: REPO } as JobRecord, credentials }, { repoRoot: checkout });
  return bindJob.mock.calls[0]![0]!;
}
const boundSandbox = (credentials: JobCredentials, settings: Record<string, string>): SandboxConfig =>
  bindingOf(credentials, settings).sandbox!;

describe("the tools bound with a job", () => {
  it("follow the operator's settings, with the retrieval tools always there", () => {
    const sandbox = boundSandbox(onOrgKey, SETTINGS);
    expect(sandbox.knowledge).toBe(true);
    expect(sandbox.external?.operatorHosts).toEqual(['cdn.example.com']);
    expect(sandbox.semanticIndex).toBeDefined();
  });

  it("never spend the operator's embedding key on an org's job", () => {
    const settings = { ...SETTINGS, CORELLIA_EMBEDDINGS_API_KEY_ENV: 'EMBED_API_KEY', EMBED_API_KEY: 'house-embedding-key' };
    expect(boundSandbox(onOrgKey, settings).semanticIndex).toBeUndefined();
    expect(boundSandbox(onHouseKey, settings).semanticIndex).toBeDefined();
  });
});

describe("what a job may teach", () => {
  it("is confined to its own repo unless that repo is the factory's", () => {
    expect(bindingOf(onOrgKey, {}).confineMemory).toBe(true);
    expect(bindingOf(onOrgKey, { FACTORY_REPO_SLUG: 'factory/corellia' }).confineMemory).toBe(true);
    expect(bindingOf(onOrgKey, { FACTORY_REPO_SLUG: REPO }).confineMemory).toBe(false);
  });
});

describe('a provider that refuses the key', () => {
  it.each([
    ['at the first call', 'start', 401, 'No auth credentials found', /OpenRouter rejected acme's API key as invalid or revoked/],
    ['in the middle of the work', 'build', 402, 'Insufficient credits', /acme's OpenRouter API key is out of credit/],
  ] as const)("blocks an org's job %s, naming the org's key", async (_name, step, status, message, reason) => {
    const calls: ModelCall[] = [];
    const { run, store } = await startWorker({ credentialsOf: () => onOrgKey, modelFetch: refusingFrom(step, status, message, calls) });
    const job = await run('job-1');

    expect(job).toMatchObject({ state: 'blocked', detail: expect.stringMatching(reason) as string });
    expect(keysUsed(calls)).toEqual([`Bearer ${ORG_KEY}`]);
    const types = (await store.list()).map((e) => e.type);
    expect(types).toContain('worktree-preserved');
    expect(types).not.toContain('blocker-routed');
    expect((await store.list({ goalId: 'job-1', type: 'blocked' })).at(-1)).toMatchObject({ brief: { question: job.detail }, resolution: 'bounce' });
  });

  it("fails a job on the house key as any provider failure does, blaming no org", async () => {
    const { run } = await startWorker({ credentialsOf: () => onHouseKey, modelFetch: refusingFrom('start', 401, 'No auth credentials found', []) });
    const job = await run('job-1');
    expect(job.state).toBe('failed');
    expect(job.detail).toContain('401');
    expect(job.detail).not.toContain('acme');
  });
});
