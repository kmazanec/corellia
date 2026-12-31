/**
 * A lesson across trees: stated by a leaf in one, given to a related goal in the
 * next, credited by how that goal turns out, and replaced or defended when a
 * later goal contradicts it. Runs the real engine with a scripted brain, on every
 * store the factory keeps its log in.
 */

import { beforeEach, expect, it } from 'vitest';
import type { Decision } from '../../src/contract/decision.js';
import type { StepOutput } from '../../src/contract/brain.js';
import type { EventStore } from '../../src/contract/events.js';
import type { DeterministicCheck } from '../../src/contract/goal-type.js';
import type { Goal, MemoryPointer } from '../../src/contract/goal.js';
import { ZERO_USAGE } from '../../src/contract/goal.js';
import type { Report } from '../../src/contract/report.js';
import { ScriptedBrain, type Script } from '../../src/brains/scripted.js';
import { Engine } from '../../src/engine/engine.js';
import { foldMemoryLedger, memoryViewOver } from '../../src/memory/ledger.js';
import { openConflicts } from '../../src/memory/conflicts.js';
import { buildRegistry, FakeBroker, leafTypeDef, makeGoal, nonLeafTypeDef } from '../engine/stubs.js';
import { describeOnEveryStore } from './stores.js';

const LESSON = {
  claim: 'Webhook deliveries must be idempotent because the worker retries them',
  evidence: 'src/delivery/worker.ts re-sends after a lost lease',
};
const OPPOSITE = {
  claim: 'Webhook deliveries need not be idempotent because the worker never retries them',
  evidence: 'src/delivery/worker.ts marks a delivery sent before posting it',
};

const rejectsWrongAnswer: DeterministicCheck = {
  name: 'answer-is-right',
  run: async (_goal, artifact) =>
    artifact?.text === 'wrong' ? { ok: false, detail: 'the answer is wrong' } : { ok: true, detail: '' },
};

const registry = buildRegistry([
  nonLeafTypeDef({ name: 'tree' }),
  leafTypeDef({
    name: 'build',
    grants: ['fs.read'],
    tier: { default: 'low', ladder: ['low'] },
    deterministic: [rejectsWrongAnswer],
  }),
]);

const split = (title: string): Decision => ({
  kind: 'split',
  children: [
    { localId: 'a', type: 'build', title, spec: {}, dependsOn: [], scope: ['src/delivery/'], budgetShare: 1 },
  ],
});

const says = (args: Record<string, unknown>): StepOutput => ({
  kind: 'tool-calls',
  calls: [{ id: 'c1', name: 'report_memory', args }],
  usage: ZERO_USAGE,
});
const delivers = (text: string): StepOutput => ({
  kind: 'artifact',
  artifact: { kind: 'text', text },
  usage: ZERO_USAGE,
});

const CONTRADICTORY = {
  pass: false,
  findings: [
    { title: 'one requires what the other rules out', dimension: 'spec' as const, severity: 'high' as const, gating: true },
  ],
};

describeOnEveryStore('a lesson across trees', (opened) => {
  let store: EventStore;
  beforeEach(() => {
    store = opened();
  });

  /** Run one tree: a root that splits into one leaf with the given title and steps. */
  async function runTree(
    id: string,
    title: string,
    steps: StepOutput[],
    judge: Script['judge'] = {},
  ): Promise<{ report: Report; injected: MemoryPointer[] }> {
    const engine = new Engine({
      registry,
      brain: new ScriptedBrain({ decide: { [id]: [split(title)] }, step: { [title]: steps }, judge }),
      store,
      memory: memoryViewOver([store]),
      broker: new FakeBroker([]),
      now: () => 1,
    });
    const report = await engine.run(makeGoal({ id, type: 'tree', title: id }));
    const received = (await store.list({ type: 'goal-received', goalId: `${id}/a` })) as { goal: Goal }[];
    return { report, injected: received[0]!.goal.memories };
  }

  const active = async () => foldMemoryLedger(await store.list()).active;

  it('is found, credited, and dropped once it fails the goals that use it', async () => {
    const first = await runTree('t1', 'Add retry with backoff to the webhook delivery worker', [
      says({ lessons: [LESSON] }),
      delivers('done'),
    ]);
    expect(first.injected).toEqual([]);
    expect(first.report.lessons).toEqual([`${LESSON.claim} (evidence: ${LESSON.evidence})`]);
    const [learned] = await active();
    expect(learned).toMatchObject({ standing: 0, goalId: 't1/a', pointer: { layer: 'project', provenance: 'provisional' } });
    const id = learned!.pointer.id;

    const second = await runTree('t2', 'Record webhook delivery failures for the operator', [
      says({ used: ['M1'] }),
      delivers('done'),
    ]);
    expect(second.injected.map((pointer) => pointer.id)).toEqual([id]);
    expect(await store.list({ type: 'memory-reinforced' })).toMatchObject([
      { goalId: 't2/a', memoryId: id, outcome: 'success' },
    ]);
    expect((await active())[0]).toMatchObject({ standing: 1, successes: 1 });

    for (const [index, tree] of ['t3', 't4', 't5'].entries()) {
      const { injected, report } = await runTree(tree, 'Batch webhook deliveries by tenant', [
        says({ used: [id] }),
        delivers('wrong'),
      ]);
      expect(injected, tree).toHaveLength(1);
      expect(report.blockers.length, tree).toBeGreaterThan(0);
      expect((await active())[0]?.standing, tree).toBe([0, -1, undefined][index]);
    }
    expect(await store.list({ type: 'memory-evicted' })).toMatchObject([
      { goalId: 't5/a', memoryId: id, reason: 'decayed' },
    ]);
    const after = await runTree('t6', 'Batch webhook deliveries by region', [delivers('done')]);
    expect(after.injected).toEqual([]);
  });

  it('is not credited by a goal that was given it and says nothing', async () => {
    await runTree('t1', 'Add retry to the webhook delivery worker', [says({ lessons: [LESSON] }), delivers('done')]);
    const silent = await runTree('t2', 'Record webhook delivery failures', [delivers('done')]);
    expect(silent.injected).toHaveLength(1);
    expect(await store.list({ type: 'memory-reinforced' })).toEqual([]);
  });

  it('keeps a secret a lesson carries out of the log', async () => {
    const secret = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
    const leaking = { claim: `The webhook worker authenticates with ${secret}`, evidence: 'src/delivery/worker.ts' };
    const { report } = await runTree('t1', 'Add retry to the webhook delivery worker', [
      says({ lessons: [leaking] }),
      delivers('done'),
    ]);
    expect(report.lessons).toEqual([]);
    expect(await store.list({ type: 'tool-call' })).toMatchObject([{ tool: 'report_memory', outcome: 'refused' }]);
    expect(JSON.stringify(await store.list())).not.toContain(secret);
  });

  it('gives way to a newer opposite while neither is proven', async () => {
    await runTree('t1', 'Add retry to the webhook delivery worker', [says({ lessons: [LESSON] }), delivers('done')]);
    const before = (await active())[0]!.pointer.id;
    await runTree('t2', 'Rework webhook delivery leases', [says({ lessons: [OPPOSITE] }), delivers('done')], {
      'judge-contradiction': [CONTRADICTORY],
    });

    expect(await store.list({ type: 'memory-conflict' })).toMatchObject([
      { goalId: 't2/a', existingId: before, resolution: 'superseded' },
    ]);
    const { injected } = await runTree('t3', 'Batch webhook deliveries by tenant', [delivers('done')]);
    expect(injected.map((pointer) => pointer.content)).toEqual([`${OPPOSITE.claim} (evidence: ${OPPOSITE.evidence})`]);
  });

  it('stands against one opposite once trusted, and asks a person at the second', async () => {
    await runTree('t1', 'Add retry to the webhook delivery worker', [says({ lessons: [LESSON] }), delivers('done')]);
    for (const tree of ['t2', 't3']) {
      await runTree(tree, 'Record webhook delivery failures', [says({ used: ['M1'] }), delivers('done')]);
    }
    const trusted = (await active())[0]!;
    expect(trusted.pointer.provenance).toBe('trusted');

    for (const tree of ['t4', 't5']) {
      await runTree(tree, `Rework webhook delivery leases in ${tree}`, [says({ lessons: [OPPOSITE] }), delivers('done')], {
        'judge-contradiction': [CONTRADICTORY],
      });
      expect((await active()).map((record) => record.pointer.id)).toEqual([trusted.pointer.id]);
    }
    expect((await store.list({ type: 'memory-conflict' })).map((event) => (event as { resolution: string }).resolution)).toEqual([
      'kept-existing',
      'escalated',
    ]);
    expect(openConflicts(foldMemoryLedger(await store.list()))).toHaveLength(1);
  });
});
