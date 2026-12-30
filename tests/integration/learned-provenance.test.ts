/**
 * What the log says about where something was learned: which repo, and at which
 * commit. Later jobs compare both with their own checkout, so they are taken from
 * the run and never from the model.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ScriptedBrain, type Script } from '../../src/brains/scripted.js';
import type { ChildPlan } from '../../src/contract/decision.js';
import { learnedRecorder } from '../../src/engine/assembly.js';
import { Engine } from '../../src/engine/engine.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { makeGoal } from '../engine/stubs.js';

let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe', encoding: 'utf-8' }).trim();
const head = () => git('rev-parse', 'HEAD');

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'corellia-provenance-')));
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'pipe' });
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  for (const dir of ['src', 'lib']) {
    mkdirSync(join(repo, dir));
    writeFileSync(join(repo, dir, 'index.ts'), 'export {};\n');
  }
  git('add', '.');
  git('commit', '-m', 'init');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

/** What a small model has been seen to write for the commit: the id of the call it asked with. */
const MADE_UP = { repoRoot: '/srv/w/.corellia/worktrees/t', generatedAtSha: 'call_CKY8xYOKTI7MGgyJvAGq4PNE' };

const map = (path: string, said: object = MADE_UP) => ({
  ...said,
  category: 'conventions',
  confidence: 'high',
  status: 'provisional',
  pointers: [{ path, note: 'how it is written' }],
  summary: 'Plain modules.',
});
const dive = (region: string, said: { repoRoot?: string; generatedAtSha?: string } = MADE_UP) => ({
  ...said,
  region,
  facts: [
    {
      claim: `${region} is empty`,
      anchors: [{ path: `${region}/index.ts`, line: 1 }],
      confidence: 'high',
      ...(said.generatedAtSha !== undefined ? { sha: said.generatedAtSha } : {}),
    },
  ],
});
const emits = (value: object) => [
  { kind: 'artifact' as const, artifact: { kind: 'text' as const, text: JSON.stringify(value) }, usage: { promptTokens: 1, completionTokens: 1, costUsd: 0.1 } },
];
const SATISFY = [{ kind: 'satisfy' as const }];
const PASSED = [{ pass: true, findings: [] }];

/** Run one learn goal through the engine, and return what it put on record. */
async function learn(type: string, scope: string[], script: Script) {
  const store = new InMemoryEventStore();
  const registry = createRegistry(starterTypes());
  const engine = new Engine({
    registry,
    brain: new ScriptedBrain(script),
    store,
    memory: { query: async () => [] },
    sandbox: { repoRoot: repo, declaredScripts: {} },
    recordLearned: learnedRecorder(store, registry),
  });
  const report = await engine.run(makeGoal({ id: 'learn', type, title: 'learn', scope, spec: {}, budget: { attempts: 3, tokens: 100_000, toolCalls: 20, wallClockMs: 600_000 } }));
  expect(report.blockers).toEqual([]);
  return (await store.list()).flatMap((e) => (e.type === 'knowledge-written' ? [e.artifact] : e.type === 'knowledge-facts-written' ? [e.facts] : []));
}

const part = (localId: string, type: string, scope: string): ChildPlan => ({ localId, type, title: localId, spec: {}, scope: [scope], budgetShare: 0.4, dependsOn: [] });
const split = (type: string, region = '') => ({
  kind: 'split' as const,
  children: [part('one', type, region === '' ? 'src' : `${region}/one`), part('two', type, region === '' ? 'lib' : `${region}/two`)],
});

describe('where something was learned', () => {
  it.each([
    ['made up by the model', MADE_UP],
    ['left out by the model', {}],
  ])('is the commit and the repo of the run when it is %s', async (_, said) => {
    const from = { repo: 'acme/widgets', repoRoot: repo, generatedAtSha: head() };
    expect(await learn('map-repo', [], { decide: { 'map-repo': SATISFY }, step: { learn: emits(map('src/index.ts', said)) } })).toMatchObject([from]);
    expect(await learn('deep-dive-region', ['src/'], { decide: { 'deep-dive-region': SATISFY }, step: { learn: emits(dive('src', said)) } })).toMatchObject([
      { ...from, region: 'src', facts: [{ sha: head() }] },
    ]);
  });

  it('is said once of a map made in parts, for the whole', async () => {
    const known = await learn('map-repo', [], {
      decide: { learn: [split('map-repo')], 'map-repo': SATISFY },
      judge: { learn: PASSED },
      step: { one: emits(map('src/index.ts')), two: emits(map('lib/index.ts')) },
    });
    expect(known).toMatchObject([
      { repo: 'acme/widgets', repoRoot: repo, generatedAtSha: head(), pointers: [{ path: 'src/index.ts' }, { path: 'lib/index.ts' }] },
    ]);
  });

  it('is said of a dive made in parts, for the region it was sent to', async () => {
    for (const name of ['one', 'two']) {
      mkdirSync(join(repo, 'src', name));
      writeFileSync(join(repo, 'src', name, 'index.ts'), 'export {};\n');
    }
    git('add', '.');
    git('commit', '-m', 'two parts');
    const known = await learn('deep-dive-region', ['src'], {
      decide: { learn: [split('deep-dive-region', 'src')], 'deep-dive-region': SATISFY },
      judge: { learn: PASSED },
      step: { one: emits(dive('src/one')), two: emits(dive('src/two')) },
    });
    expect(known.at(-1)).toMatchObject({ repo: 'acme/widgets', region: 'src', generatedAtSha: head(), facts: [{ sha: head() }, { sha: head() }] });
  });

  it('is not a clean commit when what was read had changed since', async () => {
    writeFileSync(join(repo, 'src', 'new.ts'), 'export const x = 1;\n');
    const at = async (type: string, scope: string[], value: object) => {
      const store = new InMemoryEventStore();
      const artifact = { kind: 'text' as const, text: JSON.stringify(value) };
      await learnedRecorder(store, createRegistry(starterTypes()))(makeGoal({ type, scope }), artifact, { repoRoot: repo, root: repo });
      const [event] = await store.list();
      return event?.type === 'knowledge-written' ? event.artifact.generatedAtSha : event?.type === 'knowledge-facts-written' ? event.facts.generatedAtSha : null;
    };
    expect(await at('map-repo', [], map('src/index.ts'))).toBe(`${head()}+uncommitted`);
    expect(await at('deep-dive-region', ['src'], dive('src'))).toBe(`${head()}+uncommitted`);
    expect(await at('deep-dive-region', ['lib'], dive('lib'))).toBe(head());
  });
});
