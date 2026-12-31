/**
 * Runs whose splits waited for a map of the repo (ADR-065). A replay starts below
 * the sandbox and knows nothing about the repo, so it takes from the log what the
 * coverage gate added, and what each piece of it was cut short by.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { ScriptedBrain, type Script } from '../../src/brains/scripted.js';
import type { FactoryEvent } from '../../src/contract/events.js';
import { defaultMintComprehension } from '../../src/engine/assembly.js';
import { Engine, type EngineOptions } from '../../src/engine/engine.js';
import { patternKey, splitSteps } from '../../src/flywheel/pattern-key.js';
import { specShape } from '../../src/flywheel/shape.js';
import { createRegistry } from '../../src/library/registry.js';
import { recordedRuns } from '../../src/replay/recorded-run.js';
import { replayRun } from '../../src/replay/replay-run.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import { MemoryEventStore, NoopMemoryView, leafTypeDef, makeGoal, nonLeafTypeDef, passVerdict, textArtifact } from '../engine/stubs.js';
import { child } from './recorded-scenario.js';

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'corellia-replay-knows-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { stdio: 'pipe' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'init');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const TYPES = [
  nonLeafTypeDef({ name: 'deliver' }),
  leafTypeDef({ name: 'build' }),
  leafTypeDef({ name: 'map-repo', kind: 'learn', leafOnly: false }),
  leafTypeDef({ name: 'judge-integration', kind: 'judge', grants: [], judgeType: null }),
];
const ROOT = makeGoal({ id: 'root', type: 'deliver', title: 'ship it', scope: [], budget: { attempts: 8, tokens: 100_000, toolCalls: 80, wallClockMs: 600_000 } });
const SPLIT = [{ ...child('build', 'build'), scope: [] }];

const costing = (costUsd: number, text: string) => ({ value: textArtifact(text), usage: { promptTokens: 1, completionTokens: 1, costUsd } });
const script = (map: ReturnType<typeof costing>[]): Script => ({
  decide: { [ROOT.title]: [{ kind: 'split', children: SPLIT }], 'map-repo': [{ kind: 'satisfy' }] },
  produce: { 'map-repo': map, build: [costing(0.5, 'built')] },
  judge: { [ROOT.title]: [passVerdict()] },
});

/** Record a run on a repo nobody has mapped. */
async function record(map: ReturnType<typeof costing>[], engine: Partial<EngineOptions> = {}): Promise<FactoryEvent[]> {
  const store = new MemoryEventStore();
  await new Engine({
    registry: createRegistry(TYPES),
    brain: new ScriptedBrain(script(map)),
    store,
    memory: new NoopMemoryView(),
    sandbox: { repoRoot: repo, declaredScripts: {} },
    knowledge: {
      query: async () => ({ headSha: 'h', artifacts: [], regionFacts: [] }),
      headSha: async () => 'h',
      validate: async () => true,
      mintComprehension: defaultMintComprehension,
    },
    goldenCapture: true,
    ...engine,
  }).run(ROOT);
  return store.list();
}

const replay = async (log: FactoryEvent[]) => (await replayRun(recordedRuns(log)[0]!, createRegistry(TYPES))).outcome;
const goals = (log: FactoryEvent[]) => log.flatMap((e) => (e.type === 'goal-received' ? [e.goalId] : []));
const outcomeOf = (log: FactoryEvent[], goalId: string) => log.flatMap((e) => (e.type === 'emitted' && e.goalId === goalId ? [e.report] : [])).at(-1);
const exhausted = (log: FactoryEvent[]) => log.flatMap((e) => (e.type === 'budget-exhausted' ? [e.dimension] : []));

it('reproduces a run that mapped the repo first', async () => {
  const log = await record([costing(0.4, 'a map')]);
  expect(goals(log)).toEqual(['root', 'root/map-architecture', 'root/map-stack', 'root/build']);
  expect(await replay(log)).toEqual({ kind: 'reproduced' });
});

it('maps nothing in the replay of a run that did not', async () => {
  const log = await record([], { knowledge: undefined });
  expect(goals(log)).toEqual(['root', 'root/build']);
  expect(await replay(log)).toEqual({ kind: 'reproduced' });
});

it('reproduces a split that was held to a signed one and had maps put ahead of it', async () => {
  const patterns = new InMemoryPatternStore();
  const signed = patternKey(specShape(ROOT), splitSteps(SPLIT));
  await patterns.record(signed, 'success');
  await patterns.promote(signed, 'trusted');
  const log = await record([costing(0.4, 'a map')], { patterns });
  expect(log).toContainEqual(expect.objectContaining({ type: 'pattern-consulted', status: 'trusted', pattern: signed }));
  expect(log).toContainEqual(expect.objectContaining({ type: 'gate-checked', ok: false }));
  expect(await replay(log)).toEqual({ kind: 'reproduced' });
});

it('says what it lacks when the repo moved under the run and a map was made again before integration', async () => {
  let head = 'h';
  const brain = new ScriptedBrain(script([costing(0.1, 'a map')]));
  const produce = brain.produce.bind(brain);
  brain.produce = async (goal, ctx) => {
    if (goal.type === 'build') head = 'moved';
    return produce(goal, ctx);
  };
  const log = await record([], {
    brain,
    knowledge: {
      query: async () => ({ headSha: head, artifacts: ['architecture' as const, 'stack' as const].map((category) => ({ category, generatedAtSha: 'h' })), regionFacts: [] }),
      headSha: async () => head,
      validate: async () => false,
      mintComprehension: defaultMintComprehension,
    },
  });
  expect(goals(log)).toEqual(['root', 'root/build', 'root/map-architecture', 'root/map-stack']);
  expect(await replay(log)).toMatchObject({ kind: 'unrecorded', missing: expect.stringContaining('the commit the repo had moved to') as string });
});

it('goes on to the work when mapping has spent its share, and reproduces that', async () => {
  const log = await record([costing(6, 'a dear map')]);
  expect(exhausted(log)).toContain('comprehension');
  expect(outcomeOf(log, 'root')).toMatchObject({ blockers: [], findings: expect.arrayContaining([expect.stringContaining('Went on without')]) as string[] });
  expect(outcomeOf(log, 'root/build')?.artifact).toEqual(textArtifact('built'));
  expect(log.some((e) => e.type === 'ceiling-reached'), 'nobody is asked about the ceiling').toBe(false);
  expect(await replay(log)).toEqual({ kind: 'reproduced' });
});

it('goes on to the work when mapping has used its time, and reproduces that', async () => {
  let time = 0;
  const brain = new ScriptedBrain(script([costing(0.1, 'a slow map')]));
  const decide = brain.decide.bind(brain);
  brain.decide = async (goal, ctx) => {
    if (goal.type === 'map-repo') time += 250_000;
    return decide(goal, ctx);
  };
  const log = await record([], { brain, now: () => time });
  expect(exhausted(log)).toEqual(['wallClockMs', 'wallClockMs']);
  expect(outcomeOf(log, 'root')?.blockers).toEqual([]);
  expect(outcomeOf(log, 'root/build')?.artifact).toEqual(textArtifact('built'));
  expect(await replay(log)).toEqual({ kind: 'reproduced' });
});
