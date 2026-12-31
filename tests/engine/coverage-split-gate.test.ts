import { describe, expect, it } from 'vitest';
import type { ChildPlan } from '../../src/contract/decision.js';
import type { MissingRequirement } from '../../src/library/coverage.js';
import {
  buildCoverageGoal,
  runKnowledgeCoverageSplitGate,
} from '../../src/engine/coverage/split-gate.js';
import {
  buildRegistry,
  leafTypeDef,
  makeGoal,
  MemoryEventStore,
  nonLeafTypeDef,
} from './stubs.js';

const child = (overrides: Partial<ChildPlan> & Pick<ChildPlan, 'localId'>): ChildPlan => ({
  localId: overrides.localId,
  type: overrides.type ?? 'impl',
  title: overrides.title ?? overrides.localId,
  spec: overrides.spec ?? {},
  dependsOn: overrides.dependsOn ?? [],
  scope: overrides.scope ?? [],
  budgetShare: overrides.budgetShare ?? 0.5,
});

function registry() {
  return buildRegistry([
    nonLeafTypeDef({ name: 'root' }),
    leafTypeDef({ name: 'impl', kind: 'make', leafOnly: true }),
    leafTypeDef({ name: 'map-repo', kind: 'learn', leafOnly: true }),
    leafTypeDef({ name: 'deep-dive-region', kind: 'learn', leafOnly: true }),
  ]);
}

describe('knowledge coverage split gate', () => {
  it('models make-leaf child scopes as the effective split scope', () => {
    const coverageGoal = buildCoverageGoal({
      goal: makeGoal({ type: 'root', scope: ['src/root'] }),
      kind: 'make',
      children: [child({ localId: 'build', scope: ['src/engine/'] })],
      repoRoot: '/repo',
      registry: registry(),
      regionExists: (_repoRoot, region) => region !== 'src/root',
    });

    expect(coverageGoal).toMatchObject({
      isRootSplit: false,
      scope: ['src/root', 'src/engine/'],
      existsByRegion: {
        'src/root': false,
        'src/engine': true,
      },
    });
  });

  it('emits a passing gate event without changing children when coverage is complete', async () => {
    const store = new MemoryEventStore();
    const children = [child({ localId: 'build', scope: ['src/engine'] })];

    const result = await runKnowledgeCoverageSplitGate({
      goal: makeGoal({ id: 'goal-1', type: 'root', scope: ['src/engine'] }),
      kind: 'make',
      children,
      repoRoot: '/repo',
      registry: registry(),
      store,
      now: () => 1,
      knowledge: {
        async query() {
          return {
            headSha: 'head',
            artifacts: [
              { repoRoot: '/repo', category: 'architecture', generatedAtSha: 'head' },
              { repoRoot: '/repo', category: 'stack', generatedAtSha: 'head' },
              { repoRoot: '/repo', category: 'conventions', generatedAtSha: 'head' },
              { repoRoot: '/repo', category: 'test-scaffold', generatedAtSha: 'head' },
            ],
            regionFacts: [
              { repoRoot: '/repo', region: 'src/engine', generatedAtSha: 'head' },
            ],
          };
        },
        async validate() {
          throw new Error('fresh artifacts should not validate');
        },
        mintComprehension: () => {
          throw new Error('coverage should pass');
        },
        regionExists: () => true,
      },
    });

    expect(result).toEqual(children);
    expect(await store.list({ type: 'gate-checked' })).toMatchObject([
      { goalId: 'goal-1', ok: true, missing: [] },
    ]);
  });

  /** A repo whose architecture map no longer holds, and whose `src/engine` has never been read. */
  const driftedRepo = {
    query: async () => ({
      headSha: 'head',
      artifacts: [
        { repoRoot: '/repo', category: 'architecture' as const, generatedAtSha: 'old' },
        { repoRoot: '/repo', category: 'stack' as const, generatedAtSha: 'head' },
      ],
      regionFacts: [],
    }),
    validate: async () => false,
    mintComprehension: (missing: MissingRequirement[]) =>
      missing.map(({ category, region }) =>
        region === undefined
          ? child({ localId: `map-${category}`, type: 'map-repo' })
          : child({ localId: `dive-${region.replace(/\W/g, '-')}`, type: 'deep-dive-region', scope: [region] }),
      ),
  };
  const gate = (store: MemoryEventStore, scope: string[], children: ChildPlan[], affordable?: (plans: ChildPlan[]) => ChildPlan[]) =>
    runKnowledgeCoverageSplitGate({
      goal: makeGoal({ type: 'root', scope }),
      kind: 'make',
      children,
      repoRoot: '/repo',
      registry: registry(),
      store,
      now: () => 2,
      knowledge: { ...driftedRepo, ...(affordable ? { affordable } : {}) },
    });

  it('injects one refresh child for a stale invalid category the goal needs', async () => {
    const store = new MemoryEventStore();
    const result = await gate(store, [], [child({ localId: 'build' })]);

    expect(result.map((plan) => [plan.localId, plan.comprehension])).toEqual([['map-architecture', true], ['build', undefined]]);
    expect(result[1]?.dependsOn).toEqual(['map-architecture']);
    expect(await store.list({ type: 'gate-checked' })).toMatchObject([
      { ok: false, missing: ['refresh:map-repo:map-architecture'] },
    ]);
  });

  it('leaves a stale map alone when the goal is bounded to a region', async () => {
    const store = new MemoryEventStore();
    const result = await gate(store, ['src/engine'], [child({ localId: 'build', scope: ['src/engine'] })]);

    expect(result.map((plan) => plan.localId)).toEqual(['dive-src-engine', 'build']);
    expect(await store.list({ type: 'knowledge-checked' })).toEqual([]);
  });

  it('starts only what the tree can afford, and says what it goes without', async () => {
    const store = new MemoryEventStore();
    const children = [child({ localId: 'a', scope: ['src/a'] }), child({ localId: 'b', scope: ['src/b'] })];
    const result = await gate(store, [], children, (plans) => plans.slice(0, 1));

    expect(result.map((plan) => [plan.localId, plan.dependsOn])).toEqual([['dive-src-a', []], ['a', ['dive-src-a']], ['b', []]]);
    expect(await store.list({ type: 'gate-checked' })).toMatchObject([
      { ok: false, missing: ['architecture:src/a', 'architecture:src/b'], skipped: ['architecture:src/b'] },
    ]);
  });

  it('gives each piece of work an id of its own', async () => {
    const taken = child({ localId: 'dive-src-a', scope: ['src/a', 'src-a', 'src/a/'] });
    const result = await gate(new MemoryEventStore(), [], [taken]);

    expect(result.map((plan) => [plan.localId, plan.scope])).toEqual([
      ['dive-src-a-2', ['src/a']],
      ['dive-src-a-3', ['src-a']],
      ['dive-src-a', ['src/a', 'src-a', 'src/a/']],
    ]);
  });
});
