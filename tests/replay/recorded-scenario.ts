/**
 * A scripted run, recorded by the production engine and broker, that takes most of
 * the turns the engine has: a split refused for its structure and proposed again, a
 * dependency between siblings, a step loop with a repeated read and a refused write,
 * a judge that sends work back for repair, and a failed check that escalates a tier.
 */

import { Engine, type EngineOptions } from '../../src/engine/engine.js';
import { Broker } from '../../src/engine/broker.js';
import { ScriptedBrain, type Script } from '../../src/brains/scripted.js';
import { createRegistry } from '../../src/library/registry.js';
import type { StepOutput } from '../../src/contract/brain.js';
import type { ChildPlan } from '../../src/contract/decision.js';
import type { FactoryEvent } from '../../src/contract/events.js';
import type { Goal } from '../../src/contract/goal.js';
import type { GoalTypeDef } from '../../src/contract/goal-type.js';
import type { ToolCall, ToolImpl } from '../../src/contract/tool.js';
import {
  MemoryEventStore,
  NoopMemoryView,
  failThenPassCheck,
  failVerdict,
  filesArtifact,
  leafTypeDef,
  makeGoal,
  nonLeafTypeDef,
  passVerdict,
  textArtifact,
} from '../engine/stubs.js';

const COST = { promptTokens: 10, completionTokens: 5, costUsd: 0.01 };

function judgeType(name: string): GoalTypeDef {
  return leafTypeDef({ name, kind: 'judge', grants: [], judgeType: null });
}

/** A fresh library: its one stateful check fails the first time it runs. */
export function library(overrides: Partial<Record<string, Partial<GoalTypeDef>>> = {}): GoalTypeDef[] {
  return [
    nonLeafTypeDef({ name: 'deliver' }),
    leafTypeDef({ name: 'build', grants: ['fs.read', 'fs.write'], judgeType: 'critique' }),
    leafTypeDef({ name: 'document', deterministic: [failThenPassCheck('links')] }),
    judgeType('critique'),
    judgeType('judge-split'),
    judgeType('judge-integration'),
  ].map((typeDef) => ({ ...typeDef, ...overrides[typeDef.name] }));
}

export const ROOT: Goal = makeGoal({
  id: 'root',
  type: 'deliver',
  title: 'ship the parser',
  scope: ['src/'],
  budget: { attempts: 8, tokens: 100_000, toolCalls: 80, wallClockMs: 600_000 },
});

export function child(localId: string, type: string, dependsOn: string[] = []): ChildPlan {
  return { localId, type, title: localId, spec: {}, dependsOn, scope: ['src/'], budgetShare: 0.5 };
}

export const SPLIT: ChildPlan[] = [child('parser', 'build'), child('guide', 'document', ['parser'])];

function calls(...toolCalls: [id: string, name: string, args: Record<string, unknown>][]): StepOutput {
  return {
    kind: 'tool-calls',
    calls: toolCalls.map(([id, name, args]): ToolCall => ({ id, name, args })),
    usage: COST,
  };
}

const SCRIPT: Script = {
  decide: {
    [ROOT.title]: [
      { kind: 'split', children: [child('parser', 'no-such-type')] },
      { kind: 'split', children: SPLIT },
    ],
  },
  step: {
    parser: [
      calls(['c1', 'read_file', { path: 'src/a.ts' }], ['c2', 'read_file', { path: 'src/a.ts' }]),
      calls(
        ['c3', 'write_file', { path: 'docs/a.md', content: 'x' }],
        ['c4', 'write_file', { path: 'src/a.ts', content: 'x' }],
        ['c5', 'read_file', { path: 'src/missing.ts' }],
      ),
      { kind: 'artifact', artifact: filesArtifact([{ path: 'src/a.ts', content: 'draft' }]), usage: COST },
    ],
  },
  repair: { parser: [filesArtifact([{ path: 'src/a.ts', content: 'repaired' }])] },
  produce: { guide: [textArtifact('first draft'), textArtifact('second draft')] },
  judge: {
    parser: [failVerdict('no error path', 'handle the empty input'), passVerdict()],
    [ROOT.title]: [passVerdict(), passVerdict()],
  },
};

const TOOLS: ToolImpl[] = ['read_file', 'write_file'].map((name) => ({
  def: { name, description: name, parameters: { type: 'object' } },
  execute: async (_goal, args) =>
    args['path'] === 'src/missing.ts' ? { ok: false, output: 'no such file' } : { ok: true, output: 'contents' },
}));

/** Run a goal through the production engine and return the log it wrote. */
export async function record(
  options: { root?: Goal; script?: Script; types?: GoalTypeDef[]; engine?: Partial<EngineOptions> } = {},
): Promise<FactoryEvent[]> {
  const store = new MemoryEventStore();
  const registry = createRegistry(options.types ?? library());
  const engine = new Engine({
    registry,
    brain: new ScriptedBrain(options.script ?? SCRIPT),
    store,
    memory: new NoopMemoryView(),
    broker: new Broker({ root: '/worktree', registry, store, tools: TOOLS }),
    goldenCapture: true,
    ...options.engine,
  });
  await engine.run(options.root ?? ROOT);
  return store.list();
}
