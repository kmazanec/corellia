/**
 * A knowledge refresh as a queue worker runs it: a `map-repo` root queued as
 * maintenance work, through the real engine and goal-type library, with the
 * coverage gate a deployed worker has. Only the model is a stand-in.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { ScriptedBrain, type Script } from '../../src/brains/scripted.js';
import type { KnowledgeCategory } from '../../src/contract/knowledge.js';
import { WorkerLoop } from '../../src/daemon/worker-loop.js';
import { assembleKnowledgeWiring, learnedRecorder } from '../../src/engine/assembly.js';
import { Engine } from '../../src/engine/engine.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { projectKnowledge } from '../../src/eventlog/projections.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { Listener } from '../../src/listener/listener.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';
import { refreshProposal } from '../../src/triage/refresh-proposal.js';

const REPO = 'acme/widgets';
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe', encoding: 'utf-8' }).trim();

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'corellia-refresh-')));
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'pipe' });
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(repo, 'package.json'), '{"dependencies":{"hono":"4.0.0"}}\n');
  writeFileSync(join(repo, 'index.js'), 'export {};\n');
  git('add', '.');
  git('commit', '-m', 'init');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

/** The model does not know where a worker keeps the repo, so what it writes for `repoRoot` is a guess. */
const artifact = (category: KnowledgeCategory, path: string) => ({
  kind: 'artifact' as const,
  artifact: {
    kind: 'text' as const,
    text: JSON.stringify({
      repoRoot: '/workspace',
      category,
      generatedAtSha: git('rev-parse', 'HEAD'),
      confidence: 'high',
      status: 'provisional',
      pointers: [{ path, note: category }],
      summary: `The ${category}.`,
    }),
  },
  usage: { promptTokens: 1, completionTokens: 1, costUsd: 0.1 },
});

async function runQueued(script: Script) {
  const store = new InMemoryEventStore();
  const registry = createRegistry(starterTypes());
  const sandbox = { repoRoot: repo, declaredScripts: {} };
  const engine = new Engine({
    registry,
    brain: new ScriptedBrain(script),
    store,
    memory: { query: async () => [] },
    sandbox,
    recordLearned: learnedRecorder(store, registry),
    knowledge: assembleKnowledgeWiring(sandbox, store, registry),
  });
  const queue = new MemoryJobQueue();
  const loop = new WorkerLoop({ id: 'w', repos: [REPO], host: 'h', link: queue, listener: new Listener({ engine, store, repoRoot: repo }), store, log: () => {} });
  await queue.register({ id: 'w', repos: [REPO], host: 'h' });
  const { commission, jobKind } = refreshProposal({ repo: REPO, orgId: null }, { sha: 'abc', categories: ['stack', 'conventions'], url: 'https://github.com/x' });
  await queue.enqueue(commission, REPO, { kind: jobKind! });
  return { store, queue, loop, id: commission.id };
}

const satisfied = { 'map-repo': [{ kind: 'satisfy' as const }] };

it('re-learns each listed category once, files it under the repo, and changes nothing in it', async () => {
  const { store, queue, loop, id } = await runQueued({
    decide: satisfied,
    step: { 'Map repo: stack': [artifact('stack', 'package.json')], 'Map repo: conventions': [artifact('conventions', 'index.js')] },
  });
  await loop.tick();

  expect(await queue.get(id), JSON.stringify(await store.list({ type: 'emitted' }), null, 1)).toMatchObject({ kind: 'maintenance', state: 'done' });
  const known = [...projectKnowledge(await store.list()).artifacts.values()].map((a) => a.artifact);
  expect(known.map((a) => [a.repoRoot, a.category]).sort()).toEqual([[repo, 'conventions'], [repo, 'stack']]);
  // The root lists its own parts: only the two mappings asked the model anything.
  expect((await store.list({ type: 'decided' })).filter((e) => e.goalId === id)).toHaveLength(1);
  expect(await store.list({ type: 'pattern-consulted' })).toHaveLength(2);
  const branch = git('branch', '--list', 'tree/*', '--format=%(refname:short)');
  expect(git('rev-parse', branch)).toBe(git('rev-parse', 'main'));
  expect(git('status', '--porcelain', '--untracked-files=no')).toBe('');
});

it('keeps what was learned and fails when one category could not be', async () => {
  const wrong = artifact('conventions', 'gone.js');
  const { store, queue, loop, id } = await runQueued({
    decide: satisfied,
    step: { 'Map repo: stack': [artifact('stack', 'package.json')], 'Map repo: conventions': [wrong] },
  });
  await loop.tick();
  expect((await queue.get(id))?.state).toBe('failed');
  expect([...projectKnowledge(await store.list()).artifacts.values()].map((a) => a.artifact.category)).toEqual(['stack']);
});

it('waits while product work is queued', async () => {
  const { queue, loop, id } = await runQueued({
    decide: { ...satisfied, 'deliver-intent': [{ kind: 'block', brief: { question: 'q', options: [], links: [], deadlineMs: 0, onTimeout: 'deny' } }] },
    step: { 'Map repo: stack': [artifact('stack', 'package.json')], 'Map repo: conventions': [artifact('conventions', 'index.js')] },
  });
  await queue.enqueue({ id: 'ship', title: 'ship', spec: {}, scope: ['src'], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 60_000 } }, REPO);
  await loop.tick();
  expect([(await queue.get('ship'))?.state, (await queue.get(id))?.state]).toEqual(['failed', 'queued']);
  await loop.tick();
  expect((await queue.get(id))?.state).toBe('done');
});
