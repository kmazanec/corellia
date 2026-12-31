/**
 * An improvement job that succeeds: a queue worker bound to the factory's own
 * repo runs a job that blocks, then the improvement job minted from it, through
 * the real engine and goal-type library to an opened PR. Only the model and
 * GitHub are stand-ins.
 *
 * The repo's published history mentions a `tree/` path, as the factory's own
 * does, so reaching the PR also shows that history does not count against the
 * change being pushed.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ScriptedBrain } from '../../src/brains/scripted.js';
import type { Decision } from '../../src/contract/decision.js';
import type { Verdict } from '../../src/contract/verdict.js';
import { openImprovementLoop } from '../../src/daemon/improvement-loop.js';
import { WorkerLoop } from '../../src/daemon/worker-loop.js';
import { Engine } from '../../src/engine/engine.js';
import type { FetchTransport } from '../../src/engine/pr-tools.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { treeSpendUsd } from '../../src/eventlog/tree-spend.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { Listener } from '../../src/listener/listener.js';
import type { MemoryConfinement } from '../../src/memory/confinement.js';
import { projectMemory } from '../../src/memory/ledger.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';

const FACTORY = 'acme/factory';
const PRODUCT = 'their/app';
const FIX = 'src/library/skills/build.md';
const PR_URL = 'https://github.com/acme/factory/pull/7';
const TOKEN = 'ghp_secret_for_this_test';

let root: string;
let repo: string;
let origin: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', encoding: 'utf-8' }).trim();

beforeEach(() => {
  vi.stubEnv('GITHUB_TOKEN', TOKEN);
  root = mkdtempSync(join(tmpdir(), 'corellia-improvement-job-'));
  repo = join(root, 'repo');
  origin = join(root, 'origin.git');
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'pipe' });
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'README.md'), '# factory\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');
  writeFileSync(join(repo, 'NOTES.md'), 'Worktrees live on tree/<id> branches.\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'notes');
  execFileSync('git', ['clone', '--bare', repo, origin], { stdio: 'pipe' });
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'fetch', 'origin');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const pass: Verdict = { pass: true, findings: [], failureSignature: null };
const usage = { promptTokens: 1, completionTokens: 1, costUsd: 0.25 };
const call = (name: string, args: Record<string, unknown>) =>
  ({ kind: 'tool-calls', calls: [{ id: name, name, args }], usage }) as const;
const done = (text: string) => ({ kind: 'artifact', artifact: { kind: 'text', text }, usage }) as const;
const blocks: Decision = {
  kind: 'block',
  brief: { question: 'No skill covers this', options: [], links: [], deadlineMs: 0, onTimeout: 'deny' },
};

/** Runs a job on `jobRepo` that ends blocked, then the improvement job it leaves behind. */
async function improveAfterBlockedJob(jobRepo: string, brain: ScriptedBrain, confineMemory: MemoryConfinement | undefined) {
  const store = new InMemoryEventStore();
  const requests: string[] = [];
  const github: FetchTransport = async (url) => {
    requests.push(url);
    return { ok: true, status: 201, json: async () => ({ html_url: PR_URL, number: 7 }) };
  };
  const engine = new Engine({
    registry: createRegistry(starterTypes()),
    brain,
    store,
    memory: { query: async () => [] },
    sandbox: {
      repoRoot: repo,
      declaredScripts: {},
      prBoundary: { repoSlug: FACTORY, factoryRepoSlug: FACTORY, fetchTransport: github },
    },
  });

  const queue = new MemoryJobQueue({ spentUsd: (id) => treeSpendUsd(store, id) });
  let loop: WorkerLoop | undefined;
  const budget = { attempts: 2, tokens: 100_000, toolCalls: 50, wallClockMs: 60_000 };
  const mintImprovement = await openImprovementLoop({
    queue,
    store,
    factoryRepo: FACTORY,
    envelope: { budget, spendCeilingUsd: 5 },
    periodMs: null,
    currentJob: () => loop?.current ?? null,
    log: () => {},
  });
  const listener = new Listener({ engine, store, repoRoot: repo, mintImprovement: mintImprovement! });
  const repos = [...new Set([FACTORY, jobRepo])];
  loop = new WorkerLoop({ id: 'w', repos, host: 'h', link: queue, listener, store, log: () => {} });
  await queue.register({ id: 'w', repos, host: 'h' });

  await queue.enqueue({ id: 'job-1', title: 'ship it', spec: {}, scope: ['src'], budget }, jobRepo);
  await loop.tick();
  expect((await queue.get('job-1'))?.state).toBe('failed');
  engine.bindJob(confineMemory === undefined ? null : { confineMemory });
  await loop.tick();
  return { store, queue, requests, job: await queue.get('improve-job-1') };
}

it('runs the improvement job a blocked job left behind, through to an opened PR', async () => {
  const brain = new ScriptedBrain({
    decide: {
      'deliver-intent': [blocks],
      'improve-factory': [
        {
          kind: 'split',
          children: [
            { localId: 'fix', type: 'implement', title: 'Extend the build skill', spec: { gap: 'no guidance' }, dependsOn: [], scope: [FIX], budgetShare: 0.7 },
            { localId: 'ship', type: 'open-pr', title: 'Open the PR', spec: { body: 'Why and proof' }, dependsOn: ['fix'], scope: [], budgetShare: 0.3 },
          ],
        },
      ],
      implement: [{ kind: 'satisfy' }],
      'open-pr': [{ kind: 'satisfy' }],
    },
    step: {
      implement: [call('write_file', { path: FIX, content: 'Name the file you change.\n' }), done('wrote the guidance')],
      'open-pr': [
        call('push_branch', {}),
        call('open_pr', { title: 'Extend the build skill', body: 'Why and proof' }),
        done(`opened ${PR_URL}`),
      ],
    },
    judge: { 'improve-factory': [pass], implement: [pass], 'judge-split': [pass], 'critique-code': [pass] },
  });

  const { store, queue, requests, job } = await improveAfterBlockedJob(FACTORY, brain, undefined);

  expect(job, JSON.stringify(await store.list({ type: 'emitted' }), null, 1)).toMatchObject({ kind: 'improvement', state: 'done' });
  expect(await store.list({ type: 'pr-opened' })).toMatchObject([{ goalId: 'improve-job-1/ship', url: PR_URL }]);
  expect(requests[0]).toContain(`/repos/${FACTORY}/pulls`);
  const branch = git(origin, 'branch', '--list', 'tree/*', '--format=%(refname:short)');
  expect(git(origin, 'show', `${branch}:${FIX}`)).toBe('Name the file you change.');
  expect(queue.envelope(FACTORY)?.spentUsd).toBeCloseTo(1.25);
  expect(JSON.stringify(await store.list())).not.toContain(TOKEN);
});

it('files a lesson true of one repo with that repo, where its next goal reads it', async () => {
  const lesson = { claim: 'The api package builds before the web package', evidence: 'web build failed without api types' };
  const promote = (localId: string, namespace: string) =>
    ({ localId, type: 'promote-memory', title: 'Keep the lesson', spec: { layer: 'project', namespace, lesson }, dependsOn: [], scope: [], budgetShare: 0.5 }) as const;
  const brain = new ScriptedBrain({
    decide: {
      'deliver-intent': [blocks],
      'improve-factory': [{ kind: 'split', children: [promote('theirs', PRODUCT), promote('strangers', 'other/app')] }],
      'promote-memory': [{ kind: 'satisfy' }, { kind: 'satisfy' }],
    },
    step: { 'promote-memory': [call('write_memory', lesson), done('kept'), call('write_memory', lesson), done('refused')] },
    judge: { 'improve-factory': [pass], 'promote-memory': [pass, pass], 'judge-split': [pass] },
  });

  const { store, job } = await improveAfterBlockedJob(PRODUCT, brain, { alsoAbout: PRODUCT });

  expect(job).toMatchObject({ repo: FACTORY, kind: 'improvement', input: { spec: { originatingRepo: PRODUCT } } });
  const remembered = async (project: string) => projectMemory(await store.list()).query('build the web package', [], { project });
  expect(await remembered(PRODUCT)).toMatchObject([{ layer: 'project', namespace: PRODUCT, provenance: 'provisional' }]);
  expect(await remembered('other/app')).toEqual([]);
});
