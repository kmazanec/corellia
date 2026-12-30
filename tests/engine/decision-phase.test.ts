import { describe, expect, it } from 'vitest';
import type { BrainContext } from '../../src/contract/brain.js';
import type { ChildPlan, Decision } from '../../src/contract/decision.js';
import type { Goal, Usage } from '../../src/contract/goal.js';
import { ZERO_USAGE } from '../../src/contract/goal.js';
import type { Artifact } from '../../src/contract/report.js';
import type { Verdict } from '../../src/contract/verdict.js';
import { resolveDecisionPhase } from '../../src/engine/decision/phase.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import {
  buildRegistry,
  leafTypeDef,
  makeGoal,
  MemoryEventStore,
  nonLeafTypeDef,
  rawBrain,
  textArtifact,
} from './stubs.js';
import type { RawBrain } from './stubs.js';

describe('resolveDecisionPhase', () => {
  it('names the split by the order it will run in, scaffold first in an empty repo', async () => {
    const store = new MemoryEventStore();
    const result = await resolveDecisionPhase({
      goal: makeGoal({ id: 'root', type: 'splitter', title: 'test goal', spec: {} }),
      typeDef: nonLeafTypeDef({ name: 'splitter' }),
      tier: 'low',
      registry: buildRegistry([
        nonLeafTypeDef({ name: 'splitter' }),
        leafTypeDef({ name: 'scaffold-project' }),
        leafTypeDef({ name: 'implement' }),
      ]),
      brain: rawBrain(decideBrain({ kind: 'split', children: [child('base', 'scaffold-project'), child('work', 'implement')] })),
      store,
      now: () => 1,
      patterns: new InMemoryPatternStore(),
      goldenCapture: false,
      emptyTarget: true,
      skillForGoalType: () => undefined,
      repoShapeForGoal: () => undefined,
      debitUsage: () => undefined,
      hasReachedCeiling: () => false,
    });

    expect(result).toMatchObject({
      kind: 'ready',
      decision: { children: [{ localId: 'base', dependsOn: [] }, { localId: 'work', dependsOn: ['base'] }] },
      pattern: 'splitter:production:new-project:whole-repo:empty => scaffold-project, implement(1)',
    });
  });

  it('records then coerces a comprehend pre-tool block into satisfy', async () => {
    const store = new MemoryEventStore();
    const debits: Usage[] = [];
    const goal = makeGoal({ id: 'root', type: 'map-repo', title: 'map repo', spec: {} });

    const result = await resolveDecisionPhase({
      goal,
      typeDef: nonLeafTypeDef({ name: 'map-repo', family: 'comprehend' }),
      tier: 'low',
      registry: buildRegistry([nonLeafTypeDef({ name: 'map-repo', family: 'comprehend' })]),
      brain: rawBrain(decideBrain(blockDecision())),
      store,
      now: () => 1,
      patterns: undefined,
      goldenCapture: false,
      skillForGoalType: () => undefined,
      repoShapeForGoal: () => undefined,
      debitUsage: (usage) => debits.push(usage),
      hasReachedCeiling: () => false,
    });

    expect(result).toMatchObject({
      kind: 'ready',
      decision: { kind: 'satisfy' },
      decideUsage: ZERO_USAGE,
      pattern: null,
    });
    expect(debits).toEqual([ZERO_USAGE]);
    expect(await store.list({ type: 'decided' })).toEqual([
      expect.objectContaining({ decision: expect.objectContaining({ kind: 'block' }) }),
    ]);
  });
});

function child(localId: string, type: string): ChildPlan {
  return { localId, type, title: localId, spec: {}, dependsOn: [], scope: ['src/'], budgetShare: 0.5 };
}

function decideBrain(decide: Decision | (() => Decision)): RawBrain {
  return {
    async decide(_goal: Goal, _ctx: BrainContext) {
      return typeof decide === 'function' ? decide() : decide;
    },
    async produce(): Promise<Artifact> {
      return textArtifact('not used');
    },
    async judge(): Promise<Verdict> {
      return { pass: true, findings: [] };
    },
    async repair(): Promise<Artifact> {
      return textArtifact('not used');
    },
  };
}

function blockDecision(): Decision {
  return {
    kind: 'block',
    brief: {
      question: 'need info?',
      options: ['deny'],
      links: [],
      deadlineMs: 1,
      onTimeout: 'deny',
    },
  };
}
