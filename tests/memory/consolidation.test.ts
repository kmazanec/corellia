/**
 * Consolidation end to end: a namespace of near-duplicates goes in, fewer and
 * better memories come out, and the log says where every one of them went. The
 * goal runs on the real library under the real engine and broker, with only the
 * brain scripted.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { StepOutput } from '../../src/contract/brain.js';
import type { EventStore, FactoryEvent } from '../../src/contract/events.js';
import { ZERO_USAGE } from '../../src/contract/goal.js';
import { ScriptedBrain } from '../../src/brains/scripted.js';
import { checkConformance } from '../../src/eventlog/conformance.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { admitMemory } from '../../src/memory/admission.js';
import { consolidateNamespace, consolidateStore } from '../../src/memory/consolidate.js';
import { parseConsolidateArgs, runConsolidate } from '../../src/memory/consolidate-cli.js';
import { namespaceState, namespaceStates } from '../../src/memory/consolidation-due.js';
import { creditUsedMemories } from '../../src/memory/credit.js';
import { consolidationSpec } from '../../src/memory/curation-spec.js';
import { foldMemoryLedger, memoryViewOver, type MemoryNamespace } from '../../src/memory/ledger.js';
import { formatLesson } from '../../src/memory/lesson.js';
import { describeOnEveryStore } from './stores.js';

const NAMESPACE: MemoryNamespace = { layer: 'type', namespace: 'implement' };
const registry = createRegistry(starterTypes());

const NEAR_DUPLICATES = [
  'Webhook deliveries are retried after a lost lease, so handlers must be idempotent',
  'Handlers for webhook deliveries must be idempotent because deliveries are retried',
  'Retried webhook deliveries reach the handler twice; make the handler idempotent',
];
const UNRELATED = 'Postgres advisory locks are released when the pool connection closes';

const calls = (...named: { name: string; args: Record<string, unknown> }[]): StepOutput => ({
  kind: 'tool-calls',
  calls: named.map((call, index) => ({ id: `c${index}`, ...call })),
  usage: ZERO_USAGE,
});
const finishes: StepOutput = { kind: 'artifact', artifact: { kind: 'text', text: 'Merged.' }, usage: ZERO_USAGE };

const scripted = (...steps: StepOutput[]) => ({
  registry,
  brain: new ScriptedBrain({ step: { 'consolidate-memory': [...steps, finishes] } }),
  now: () => 100,
});

async function learn(store: EventStore, claim: string, goalId = 'earlier/a'): Promise<string> {
  const content = formatLesson({ claim, evidence: `seen in ${goalId}` });
  const outcome = await admitMemory({ store, judge: undefined, now: () => 1, goalId, namespace: NAMESPACE, content });
  expect(outcome.kind, claim).toBe('admitted');
  return outcome.id;
}

const activeClaims = async (store: EventStore) =>
  foldMemoryLedger(await store.list()).active.map((record) => record.pointer.content);

describeOnEveryStore('consolidating a namespace', (opened) => {
  let store: EventStore;
  let duplicates: string[];
  let unrelated: string;

  beforeEach(async () => {
    store = opened();
    duplicates = [];
    for (const [index, claim] of NEAR_DUPLICATES.entries()) duplicates.push(await learn(store, claim, `t${index}/a`));
    unrelated = await learn(store, UNRELATED);
  });

  it('leaves fewer, better memories, and an event for each that left', async () => {
    const distilled = {
      claim: 'Webhook deliveries are retried, so every delivery handler must be idempotent',
      evidence: 'three goals saw a delivery handled twice after a lost lease',
    };
    const outcome = await consolidateNamespace(
      store,
      NAMESPACE,
      scripted(calls({ name: 'write_memory', args: { ...distilled, replaces: duplicates } })),
    );

    expect(outcome).toMatchObject({ before: 4, after: 2, unread: 0, blockers: [] });
    expect(await activeClaims(store)).toEqual([expect.stringContaining(UNRELATED), formatLesson(distilled)]);

    const heir = foldMemoryLedger(await store.list()).active.find((record) => record.pointer.id !== unrelated)!;
    expect(heir.pointer).toMatchObject({ ...NAMESPACE, provenance: 'provisional' });
    expect(await store.list({ type: 'memory-evicted' })).toEqual(
      duplicates.map((memoryId) => ({
        type: 'memory-evicted',
        at: 100,
        goalId: outcome!.goalId,
        memoryId,
        reason: 'consolidated',
        supersededBy: heir.pointer.id,
      })),
    );
    // The originals are still readable, each with what replaced it.
    expect(outcome!.retired.map((gone) => gone.pointer.content)).toEqual(
      NEAR_DUPLICATES.map((claim) => expect.stringContaining(claim)),
    );

    const found = await memoryViewOver([store]).query('Retry webhook deliveries idempotently', [], { goalType: 'implement' });
    expect(found.map((pointer) => pointer.id)).toEqual([heir.pointer.id]);
  });

  it('merges into a trusted memory, never out of it', async () => {
    const trusted = duplicates[1]!;
    for (const goalId of ['x/a', 'y/a']) {
      await creditUsedMemories({ stores: [store], goalId, memoriesUsed: [trusted], outcome: 'success', now: () => 2 });
    }
    const merge = { claim: 'Webhook delivery handlers must be idempotent', evidence: 'retries', replaces: duplicates };
    await consolidateNamespace(
      store,
      NAMESPACE,
      scripted(
        calls({ name: 'write_memory', args: merge }),
        calls(
          { name: 'retire_memory', args: { id: trusted, into: duplicates[0] } },
          { name: 'retire_memory', args: { id: duplicates[0], into: trusted } },
          { name: 'retire_memory', args: { id: duplicates[2], into: trusted } },
        ),
      ),
    );
    const { active } = foldMemoryLedger(await store.list());
    expect(active.map((record) => record.pointer.id).sort()).toEqual([trusted, unrelated].sort());
    expect(active.find((record) => record.pointer.id === trusted)?.pointer.provenance).toBe('trusted');
  });

  it('checks a merged claim against the memories it leaves, in a run that conforms', async () => {
    const dissent = 'Webhook delivery handlers must not be idempotent when deliveries are batched';
    const outcome = await admitMemory({
      store,
      judge: async () => 'compatible',
      now: () => 1,
      goalId: 'earlier/b',
      namespace: NAMESPACE,
      content: formatLesson({ claim: dissent, evidence: 'batch.ts' }),
    });
    expect(outcome.kind).toBe('admitted');

    const merge = { claim: 'Webhook delivery handlers must be idempotent', evidence: 'retries', replaces: duplicates };
    const brain = new ScriptedBrain({
      step: { 'consolidate-memory': [calls({ name: 'write_memory', args: merge }), finishes] },
      judge: { 'judge-contradiction': [{ pass: true, findings: [] }] },
    });
    const deps = { registry, brain, now: () => 100 };
    expect(await consolidateNamespace(store, NAMESPACE, deps)).toMatchObject({ before: 5, after: 3, blockers: [] });
    expect(await store.list({ type: 'judge-verdict' })).toHaveLength(1);
    expect(checkConformance(await store.list(), { registry })).toEqual([]);
  });

  it('refuses a merge the memories do not support', async () => {
    const refusals = [
      { claim: 'Webhook delivery handlers must be idempotent', evidence: 'retries', replaces: [duplicates[0], unrelated] },
      { claim: 'Webhook delivery handlers must not be idempotent', evidence: 'retries', replaces: duplicates },
      { claim: 'Webhook delivery handlers must be idempotent', evidence: 'retries', replaces: [duplicates[0]] },
      { claim: 'Webhook delivery handlers must be idempotent', evidence: 'retries', replaces: [duplicates[0], 'mem:made-up'] },
      { claim: 'Webhook delivery handlers must be idempotent', evidence: '', replaces: duplicates },
    ];
    const before = await activeClaims(store);
    const outcome = await consolidateNamespace(
      store,
      NAMESPACE,
      scripted(calls(...refusals.map((args) => ({ name: 'write_memory', args })))),
    );
    expect(outcome).toMatchObject({ before: 4, after: 4, retired: [] });
    expect(await activeClaims(store)).toEqual(before);
    const attempts = (await store.list({ type: 'tool-call' })) as Extract<FactoryEvent, { type: 'tool-call' }>[];
    expect(attempts.map((attempt) => attempt.outcome)).toEqual(refusals.map(() => 'refused'));
  });
});

describe('when a namespace is due', () => {
  const written = (id: string, goalId = 'g/a', namespace = NAMESPACE): FactoryEvent => ({
    type: 'memory-written',
    at: 1,
    goalId,
    pointer: { id, ...namespace, content: `claim ${id}`, provenance: 'provisional' },
  });
  const run = (goalId: string, blockers: string[], during: FactoryEvent[] = []): FactoryEvent[] => [
    {
      type: 'goal-received',
      at: 50,
      goalId,
      goal: {
        id: goalId,
        type: 'consolidate-memory',
        parentId: null,
        title: 'Consolidate',
        spec: { ...NAMESPACE, memories: [] },
        intent: 'production',
        scope: [],
        budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 },
        memories: [],
      },
    },
    ...during,
    {
      type: 'emitted',
      at: 60,
      goalId,
      report: { artifact: null, proof: [], lessons: [], memoriesUsed: [], blockers, findings: [], learned: '' },
    },
  ];
  const three = ['a', 'b', 'c'].map((id) => written(id));

  it('counts what was written, per namespace', () => {
    const other = { layer: 'global' as const };
    const states = namespaceStates([...three, written('d', 'g/a', other)], 3);
    expect(states).toEqual([
      { ...NAMESPACE, active: 3, accrued: 3, due: true },
      { ...other, active: 1, accrued: 1, due: false },
    ]);
    expect(namespaceState(three, NAMESPACE, 4).due).toBe(false);
  });

  it('starts over at a completed consolidation, keeping what arrived while it ran', () => {
    const during = [written('merged', 'run-1'), written('late')];
    expect(namespaceState([...three, ...run('run-1', [], during)], NAMESPACE, 3)).toMatchObject({
      accrued: 1,
      due: false,
      lastConsolidatedAt: 50,
    });
  });

  it('does not start over at a consolidation that blocked', () => {
    expect(namespaceState([...three, ...run('run-1', ['out of budget'])], NAMESPACE, 3)).toMatchObject({
      accrued: 3,
      due: true,
    });
  });
});

describe('a namespace too large for one run', () => {
  it('reads the memories that have the closest neighbours', () => {
    const claims = [
      ...Array.from({ length: 45 }, (_, index) => `Topic${index} alpha${index} beta${index} gamma${index}`),
      ...NEAR_DUPLICATES,
    ];
    const ledger = foldMemoryLedger(
      claims.map((claim, index) => ({
        type: 'memory-written' as const,
        at: index,
        goalId: 'g/a',
        pointer: { id: `m${index}`, ...NAMESPACE, content: claim, provenance: 'provisional' as const },
      })),
    );
    const { memories } = consolidationSpec(ledger, NAMESPACE);
    expect(memories).toHaveLength(40);
    expect(memories.map((entry) => entry.claim)).toEqual(expect.arrayContaining(NEAR_DUPLICATES));
  });
});

describe('corellia consolidate', () => {
  const quiet = { out: [] as string[], log: (line: string) => quiet.out.push(line), error: (line: string) => quiet.out.push(line) };
  const noModel = () => {
    throw new Error('no run was expected');
  };
  beforeEach(() => {
    quiet.out = [];
  });

  it('lists and idles without connecting a model', async () => {
    const store = new InMemoryEventStore();
    await learn(store, UNRELATED);
    expect(await runConsolidate(parseConsolidateArgs(['--list']), [store, store], noModel, quiet)).toBe(0);
    expect(quiet.out).toEqual(['  type implement: 1 in force, not due (1 of 8 new)']);
    expect(await runConsolidate(parseConsolidateArgs([]), [store], noModel, quiet)).toBe(0);
    expect(await runConsolidate(parseConsolidateArgs(['--lyer', 'type']), [store], noModel, quiet)).toBe(2);
  });

  it('runs a named namespace before it is due, and a store only what is', async () => {
    const store = new InMemoryEventStore();
    const ids = [await learn(store, NEAR_DUPLICATES[0]!), await learn(store, NEAR_DUPLICATES[1]!)];
    expect(await consolidateStore(store, scripted())).toEqual([]);
    const deps = scripted(calls({ name: 'retire_memory', args: { id: ids[0], into: ids[1] } }));
    expect(await runConsolidate(parseConsolidateArgs(['--layer', 'type']), [store], () => deps, quiet)).toBe(0);
    expect(quiet.out[0]).toMatch(/^type implement: 2 memories → 1 /);
    expect(quiet.out[1]).toBe(`  retired ${ids[0]} (consolidated into ${ids[1]})`);
  });
});
