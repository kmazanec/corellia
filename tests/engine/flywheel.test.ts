/**
 * Flywheel integration tests for the engine's DECIDE path.
 *
 * Each test narrows to one flywheel contract:
 *  1. Signed split — the brain still decides, and the split eval still judges.
 *  2. Provisional split — arrives as patternHint in the BrainContext.
 *  3. Terraced scan — k lens-diverse decides, judge-split picks winner; losers
 *     land in findings; no-pass falls through with best verdict as priorAttempt.
 *  4. Pattern recorded — one outcome per finished tree.
 *  5. Recurring shape — second run is offered the split of the first.
 *
 * tests/flywheel/learning.test.ts follows the same path down to the prompt.
 */

import { describe, it, expect } from 'vitest';
import { Engine } from '../../src/engine/engine.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import {
  MemoryEventStore,
  NoopMemoryView,
  buildRegistry,
  leafTypeDef,
  nonLeafTypeDef,
  makeGoal,
  textArtifact,
  passVerdict,
  failVerdict,
  rawBrain,
} from './stubs.js';
import type { RawBrain } from './stubs.js';
import type { ChildPlan, Decision } from '../../src/contract/decision.js';
import type { GoalTypeDef } from '../../src/contract/goal-type.js';
import type { BrainContext } from '../../src/contract/brain.js';
import type { Goal } from '../../src/contract/goal.js';
import type { Artifact } from '../../src/contract/report.js';
import type { Verdict } from '../../src/contract/verdict.js';
import type { SplitPattern } from '../../src/contract/pattern.js';

// ── shared split fixture ──────────────────────────────────────────────────

function oneChildSplit(): ChildPlan[] {
  return [
    {
      localId: 'a',
      type: 'leaf',
      title: 'child A',
      spec: {},
      dependsOn: [],
      scope: [],
      budgetShare: 1.0,
    },
  ];
}

/** The key the engine files the split above under, for the goals these tests run. */
const GOAL_SHAPE = 'splitter:production:whole-repo:empty';
const ONE_LEAF = `${GOAL_SHAPE} => leaf`;

/** A pattern store in which the split above has delivered once. */
async function provenStore(status: SplitPattern['status'] = 'provisional'): Promise<InMemoryPatternStore> {
  const patterns = new InMemoryPatternStore();
  await patterns.record(ONE_LEAF, 'success');
  await patterns.promote(ONE_LEAF, status);
  return patterns;
}

/** Run one splitter goal whose brain answers with `decide` and passes everything else. */
async function runSplitter(params: {
  patterns: InMemoryPatternStore;
  decide: (ctx: BrainContext) => Decision;
  onJudge?: () => void;
  types?: GoalTypeDef[];
}) {
  const store = new MemoryEventStore();
  const contexts: BrainContext[] = [];
  const engine = new Engine({
    registry: buildRegistry([nonLeafTypeDef({ name: 'splitter' }), ...(params.types ?? [leafTypeDef({ name: 'leaf' })])]),
    brain: rawBrain({
      async decide(_goal, ctx) {
        contexts.push(ctx);
        return params.decide(ctx);
      },
      async produce() {
        return textArtifact('output');
      },
      async judge() {
        params.onJudge?.();
        return passVerdict();
      },
      async repair() {
        return textArtifact('repaired');
      },
    }),
    store,
    memory: new NoopMemoryView(),
    patterns: params.patterns,
  });
  const report = await engine.run(makeGoal({ type: 'splitter', id: 'root', title: 'test goal', spec: {} }));
  return { store, contexts, report };
}

const split = (children: ChildPlan[]) => ({ kind: 'split' as const, children });
const twoInTurn = () => split([
  ...oneChildSplit(),
  { ...oneChildSplit()[0]!, localId: 'b', dependsOn: ['a'], budgetShare: 0.5 },
]);

// ── 1. SIGNED SPLIT — followed, still decided and judged ──────────────────

describe('flywheel — a signed split', () => {
  it('goes to the brain, which writes the children, and the split eval still judges them', async () => {
    let judged = 0;
    const { contexts, report, store } = await runSplitter({
      patterns: await provenStore('trusted'),
      decide: () => split(oneChildSplit()),
      onJudge: () => judged++,
      types: [leafTypeDef({ name: 'leaf' }), leafTypeDef({ name: 'judge-split', kind: 'judge', judgeType: null })],
    });

    expect(report.blockers).toEqual([]);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.patternHint).toMatchObject({ status: 'trusted', shape: ONE_LEAF });
    expect(judged).toBeGreaterThan(0);
    expect(await store.list({ type: 'pattern-consulted' })).toMatchObject([
      { shape: GOAL_SHAPE, status: 'trusted', pattern: ONE_LEAF },
    ]);
  });

  it('is asked for once more when the split departs from it; the second answer stands', async () => {
    const patterns = await provenStore('trusted');
    const { contexts, report } = await runSplitter({ patterns, decide: twoInTurn });

    expect(report.blockers).toEqual([]);
    expect(contexts).toHaveLength(2);
    expect(contexts[1]?.decideCorrection).toContain('Your split was: leaf, leaf(1)');
    // What was built is what is counted. The signed split gains nothing from it.
    expect(await patterns.find(ONE_LEAF)).toMatchObject({ uses: 1 });
    expect(await patterns.find(`${GOAL_SHAPE} => leaf, leaf(1)`)).toMatchObject({ successes: 1, status: 'provisional' });
  });

  it('governs how a goal is split, not whether', async () => {
    const { contexts, report } = await runSplitter({
      patterns: await provenStore('trusted'),
      decide: () => ({ kind: 'satisfy' }),
    });
    expect(report.blockers).toEqual([]);
    expect(contexts).toHaveLength(1);
  });
});

// ── 2. PROVISIONAL SPLIT — arrives as patternHint ─────────────────────────

describe('flywheel — a provisional split arrives as patternHint', () => {
  it('is a hint the brain may ignore, with no second question', async () => {
    const { contexts, store } = await runSplitter({ patterns: await provenStore(), decide: twoInTurn });

    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.patternHint).toEqual({
      shape: ONE_LEAF,
      goalShape: GOAL_SHAPE,
      steps: [{ type: 'leaf', many: false, after: [] }],
      status: 'provisional',
      uses: 1,
      successes: 1,
      failures: 0,
    });
    expect(await store.list({ type: 'pattern-consulted' })).toMatchObject([{ status: 'provisional' }]);
  });

  it('is absent when nothing is on record, or when the split names a type this worker lacks', async () => {
    const empty = await runSplitter({ patterns: new InMemoryPatternStore(), decide: () => split(oneChildSplit()) });
    expect(empty.contexts[0]).not.toHaveProperty('patternHint');

    const foreign = new InMemoryPatternStore();
    await foreign.record(`${GOAL_SHAPE} => type-of-another-library`, 'success');
    const { contexts, store } = await runSplitter({ patterns: foreign, decide: () => split(oneChildSplit()) });
    expect(contexts[0]).not.toHaveProperty('patternHint');
    expect(await store.list({ type: 'pattern-consulted' })).toMatchObject([{ status: 'none' }]);
  });
});

// ── 3. TERRACED SCAN ──────────────────────────────────────────────────────

describe('flywheel — terraced scan', () => {
  it('calls brain.decide k times with distinct lenses', async () => {
    const store = new MemoryEventStore();
    const patterns = new InMemoryPatternStore(); // no memo → triggers scan

    const lensesUsed: string[] = [];

    const brain: RawBrain = {
      async decide(_goal: Goal, ctx: BrainContext) {
        if (ctx.lens !== undefined) lensesUsed.push(ctx.lens);
        return { kind: 'split' as const, children: oneChildSplit() };
      },
      async produce() {
        return textArtifact('output');
      },
      async judge() {
        return passVerdict();
      },
      async repair() {
        return textArtifact('repaired');
      },
    };

    const registry = buildRegistry([
      nonLeafTypeDef({
        name: 'splitter',
        scan: { k: 3, lenses: ['architect', 'reuse', 'contrarian'] },
      }),
      leafTypeDef({ name: 'leaf' }),
      leafTypeDef({ name: 'judge-split', kind: 'judge', leafOnly: true, judgeType: null }),
    ]);

    const engine = new Engine({
      registry,
      brain: rawBrain(brain),
      store,
      memory: new NoopMemoryView(),
      patterns,
    });

    const goal = makeGoal({ type: 'splitter', id: 'root', title: 'test goal', spec: {} });
    await engine.run(goal);

    // k=3 lens-diverse calls: each should carry a different lens from the list
    expect(lensesUsed).toHaveLength(3);
    expect(lensesUsed[0]).toBe('architect');
    expect(lensesUsed[1]).toBe('reuse');
    expect(lensesUsed[2]).toBe('contrarian');
  });

  it('judge-split picks the first passing winner', async () => {
    const store = new MemoryEventStore();
    const patterns = new InMemoryPatternStore();

    let judgeCallCount = 0;
    // candidate 0 fails, candidate 1 passes, candidate 2 passes
    // winner must be candidate 1 (first pass)
    const brain: RawBrain = {
      async decide(_goal: Goal, _ctx: BrainContext) {
        return { kind: 'split' as const, children: oneChildSplit() };
      },
      async produce() {
        return textArtifact('output');
      },
      async judge(_goal: Goal, _subject: Artifact, _rubric: string, _ctx: BrainContext) {
        judgeCallCount++;
        if (judgeCallCount === 1) return failVerdict('candidate-0-fails');
        return passVerdict();
      },
      async repair() {
        return textArtifact('repaired');
      },
    };

    const registry = buildRegistry([
      nonLeafTypeDef({
        name: 'splitter',
        scan: { k: 3, lenses: ['l1', 'l2', 'l3'] },
      }),
      leafTypeDef({ name: 'leaf' }),
      leafTypeDef({ name: 'judge-split', kind: 'judge', leafOnly: true, judgeType: null }),
    ]);

    const engine = new Engine({
      registry,
      brain: rawBrain(brain),
      store,
      memory: new NoopMemoryView(),
      patterns,
    });

    const goal = makeGoal({ type: 'splitter', id: 'root', title: 'test goal', spec: {} });
    const report = await engine.run(goal);

    expect(report.blockers).toHaveLength(0);
    // 3 scan judges + possibly 1 split-eval judge for the winner = at least 3
    expect(judgeCallCount).toBeGreaterThanOrEqual(3);
  });

  it('exactly one decided event for the goal; losing candidates are in report findings', async () => {
    const store = new MemoryEventStore();
    const patterns = new InMemoryPatternStore();

    // All candidates pass — winner is first (all identical splits), other two are losers.
    // judge returns passVerdict() so the first candidate wins; losers are the other two.
    const brain: RawBrain = {
      async decide(_goal: Goal, _ctx: BrainContext) {
        return { kind: 'split' as const, children: oneChildSplit() };
      },
      async produce() {
        return textArtifact('output');
      },
      async judge() {
        return passVerdict();
      },
      async repair() {
        return textArtifact('repaired');
      },
    };

    const registry = buildRegistry([
      nonLeafTypeDef({
        name: 'splitter',
        scan: { k: 3, lenses: ['l1', 'l2', 'l3'] },
      }),
      leafTypeDef({ name: 'leaf' }),
      leafTypeDef({ name: 'judge-split', kind: 'judge', leafOnly: true, judgeType: null }),
    ]);

    const engine = new Engine({
      registry,
      brain: rawBrain(brain),
      store,
      memory: new NoopMemoryView(),
      patterns,
    });

    const goal = makeGoal({ type: 'splitter', id: 'root', title: 'test goal', spec: {} });
    const report = await engine.run(goal);

    // Exactly one decided event for the root goal (the winner's).
    // Losers do NOT get their own decided events.
    const decidedEvents = await store.list({ type: 'decided' });
    const rootDecided = decidedEvents.filter(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (e) => (e as any).goalId === 'root',
    );
    expect(rootDecided).toHaveLength(1);

    // The two losing candidates surface as findings in the report.
    expect(report.findings.length).toBeGreaterThanOrEqual(2);
    const altFindings = report.findings.filter((f) => f.startsWith('alternative considered'));
    expect(altFindings.length).toBeGreaterThanOrEqual(2);
  });

  it('when no candidate passes, falls through to single-decide with best verdict as priorAttempt', async () => {
    const store = new MemoryEventStore();
    const patterns = new InMemoryPatternStore();

    let fallbackPriorAttempt: { artifact: Artifact | null; verdict: Verdict } | undefined;
    let decideCallCount = 0;

    const brain: RawBrain = {
      async decide(_goal: Goal, ctx: BrainContext) {
        decideCallCount++;
        if (decideCallCount <= 3) {
          // k=3 scan candidates — all fail judge
          return { kind: 'split' as const, children: oneChildSplit() };
        }
        // Fallback decide — capture priorAttempt
        fallbackPriorAttempt = ctx.priorAttempt;
        return { kind: 'split' as const, children: oneChildSplit() };
      },
      async produce() {
        return textArtifact('output');
      },
      async judge(_goal: Goal, _subject: Artifact, rubric: string, _ctx: BrainContext) {
        // All scan-judge calls fail; other calls pass (so the engine doesn't block)
        if (rubric.startsWith('Evaluate the split')) return failVerdict('scan-fail');
        return passVerdict();
      },
      async repair() {
        return textArtifact('repaired');
      },
    };

    const registry = buildRegistry([
      nonLeafTypeDef({
        name: 'splitter',
        scan: { k: 3, lenses: ['l1', 'l2', 'l3'] },
      }),
      leafTypeDef({ name: 'leaf' }),
      leafTypeDef({ name: 'judge-split', kind: 'judge', leafOnly: true, judgeType: null }),
    ]);

    const engine = new Engine({
      registry,
      brain: rawBrain(brain),
      store,
      memory: new NoopMemoryView(),
      patterns,
    });

    const goal = makeGoal({
      type: 'splitter',
      id: 'root',
      title: 'test goal',
      spec: {},
      budget: { attempts: 20, tokens: 100000, toolCalls: 100, wallClockMs: 60000 },
    });

    await engine.run(goal);

    // Fallback decide was called (4th decide call)
    expect(decideCallCount).toBeGreaterThanOrEqual(4);
    // priorAttempt was passed to the fallback decide
    expect(fallbackPriorAttempt).toBeDefined();
    expect(fallbackPriorAttempt?.verdict).toBeDefined();
  });

  it('scan does not trigger when k=1', async () => {
    // k=1 means no tournament — single derive path even with scan declared
    const store = new MemoryEventStore();
    const patterns = new InMemoryPatternStore();

    let lensPassedToDecide: string | undefined = 'not-set';

    const brain: RawBrain = {
      async decide(_goal: Goal, ctx: BrainContext) {
        lensPassedToDecide = ctx.lens;
        return { kind: 'split' as const, children: oneChildSplit() };
      },
      async produce() {
        return textArtifact('output');
      },
      async judge() {
        return passVerdict();
      },
      async repair() {
        return textArtifact('repaired');
      },
    };

    const registry = buildRegistry([
      nonLeafTypeDef({
        name: 'splitter',
        scan: { k: 1, lenses: ['architect'] }, // k=1 → no scan
      }),
      leafTypeDef({ name: 'leaf' }),
      leafTypeDef({ name: 'judge-split', kind: 'judge', leafOnly: true, judgeType: null }),
    ]);

    const engine = new Engine({
      registry,
      brain: rawBrain(brain),
      store,
      memory: new NoopMemoryView(),
      patterns,
    });

    const goal = makeGoal({ type: 'splitter', id: 'root', title: 'test goal', spec: {} });
    await engine.run(goal);

    // No lens in the single-derive path
    expect(lensPassedToDecide).toBeUndefined();
  });
});

// ── 4. PATTERN RECORDED — outcome written after split ─────────────────────

describe('flywheel — pattern recorded after split', () => {
  it('records success when split completes with no blockers', async () => {
    const store = new MemoryEventStore();
    const patterns = new InMemoryPatternStore();

    const brain: RawBrain = {
      async decide() {
        return { kind: 'split' as const, children: oneChildSplit() };
      },
      async produce() {
        return textArtifact('output');
      },
      async judge() {
        return passVerdict();
      },
      async repair() {
        return textArtifact('repaired');
      },
    };

    const registry = buildRegistry([
      nonLeafTypeDef({ name: 'splitter' }),
      leafTypeDef({ name: 'leaf' }),
    ]);

    const engine = new Engine({
      registry,
      brain: rawBrain(brain),
      store,
      memory: new NoopMemoryView(),
      patterns,
    });

    const goal = makeGoal({ type: 'splitter', id: 'root', title: 'test goal', spec: {} });
    await engine.run(goal);

    const memos = await patterns.list();
    expect(memos).toHaveLength(1);
    expect(memos[0]?.successes).toBe(1);
    expect(memos[0]?.failures).toBe(0);
    expect(memos[0]?.status).toBe('provisional');

    const recorded = await store.list({ type: 'pattern-recorded' });
    expect(recorded).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((recorded[0] as any).outcome).toBe('success');
  });

  it('records failure when split completes with blockers', async () => {
    const store = new MemoryEventStore();
    const patterns = new InMemoryPatternStore();

    const brain: RawBrain = {
      async decide() {
        return { kind: 'split' as const, children: oneChildSplit() };
      },
      async produce() {
        return textArtifact('output');
      },
      async judge(_goal, _subject, rubric) {
        // Integration eval fails → blockers in report
        if (rubric.startsWith('Does the integrated')) {
          return failVerdict('integration-fail');
        }
        return passVerdict();
      },
      async repair() {
        return textArtifact('repaired');
      },
    };

    const registry = buildRegistry([
      nonLeafTypeDef({ name: 'splitter' }),
      leafTypeDef({ name: 'leaf', judgeType: null }),
      // judge-integration is present → triggers the integration eval
      leafTypeDef({ name: 'judge-integration', leafOnly: true, judgeType: null }),
    ]);

    const engine = new Engine({
      registry,
      brain: rawBrain(brain),
      store,
      memory: new NoopMemoryView(),
      patterns,
    });

    const goal = makeGoal({ type: 'splitter', id: 'root', title: 'test goal', spec: {} });
    await engine.run(goal);

    const memos = await patterns.list();
    expect(memos).toHaveLength(1);
    expect(memos[0]?.failures).toBe(1);
    expect(memos[0]?.successes).toBe(0);

    const recorded = await store.list({ type: 'pattern-recorded' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((recorded[0] as any).outcome).toBe('failure');
  });

  it('engine never calls patterns.promote — that is the human authority path', async () => {
    const store = new MemoryEventStore();

    // Wrap InMemoryPatternStore and assert promote is never called.
    const inner = new InMemoryPatternStore();
    const patterns: typeof inner & { promoteCalled: boolean } = {
      ...inner,
      promoteCalled: false,
      async match(goalShape) { return inner.match(goalShape); },
      async find(shape) { return inner.find(shape); },
      async record(shape, outcome) { return inner.record(shape, outcome); },
      async promote(shape, to) {
        (this as typeof patterns).promoteCalled = true;
        return inner.promote(shape, to);
      },
      async list() { return inner.list(); },
    };

    const brain: RawBrain = {
      async decide() {
        return { kind: 'split' as const, children: oneChildSplit() };
      },
      async produce() {
        return textArtifact('output');
      },
      async judge() {
        return passVerdict();
      },
      async repair() {
        return textArtifact('repaired');
      },
    };

    const registry = buildRegistry([
      nonLeafTypeDef({ name: 'splitter' }),
      leafTypeDef({ name: 'leaf' }),
    ]);

    const engine = new Engine({
      registry,
      brain: rawBrain(brain),
      store,
      memory: new NoopMemoryView(),
      patterns,
    });

    const goal = makeGoal({ type: 'splitter', id: 'root', title: 'test goal', spec: {} });
    await engine.run(goal);

    expect(patterns.promoteCalled).toBe(false);
  });
});

// ── 5. RECURRING SHAPE — second run finds the memo from the first ──────────

describe('flywheel — recurring shape', () => {
  it('second run consults the provisional memo written by the first', async () => {
    const store = new MemoryEventStore();
    const patterns = new InMemoryPatternStore();

    const brain: RawBrain = {
      async decide() {
        return { kind: 'split' as const, children: oneChildSplit() };
      },
      async produce() {
        return textArtifact('output');
      },
      async judge() {
        return passVerdict();
      },
      async repair() {
        return textArtifact('repaired');
      },
    };

    const registry = buildRegistry([
      nonLeafTypeDef({ name: 'splitter' }),
      leafTypeDef({ name: 'leaf' }),
    ]);

    const engine = new Engine({
      registry,
      brain: rawBrain(brain),
      store,
      memory: new NoopMemoryView(),
      patterns,
    });

    // First run — writes the memo.
    const goal1 = makeGoal({ type: 'splitter', id: 'run1', title: 'test goal', spec: {} });
    await engine.run(goal1);

    const memosAfterFirst = await patterns.list();
    expect(memosAfterFirst).toHaveLength(1);
    expect(memosAfterFirst[0]?.uses).toBe(1);

    // Second run — same shape → consults the memo.
    const goal2 = makeGoal({ type: 'splitter', id: 'run2', title: 'test goal', spec: {} });
    await engine.run(goal2);

    const memosAfterSecond = await patterns.list();
    expect(memosAfterSecond).toHaveLength(1);
    // uses increments: first record + second record = 2
    expect(memosAfterSecond[0]?.uses).toBe(2);

    // Second run's pattern-consulted event shows provisional (not none)
    const allConsulted = await store.list({ type: 'pattern-consulted' });
    const secondRunConsulted = allConsulted.filter(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (e) => (e as any).goalId === 'run2',
    );
    expect(secondRunConsulted).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((secondRunConsulted[0] as any).status).toBe('provisional');
  });
});
