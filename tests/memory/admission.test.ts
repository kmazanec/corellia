/**
 * Who stands when a new claim meets an old one: the policy of ADR-060, and the
 * promise under it that two claims found opposed are never both in force.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { EventStore, FactoryEvent } from '../../src/contract/events.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { admitMemory, memoryId, type AdmissionRequest } from '../../src/memory/admission.js';
import { openConflicts, settleConflict } from '../../src/memory/conflicts.js';
import type { ContradictionFinding } from '../../src/memory/contradiction-judge.js';
import { creditUsedMemories } from '../../src/memory/credit.js';
import { foldMemoryLedger } from '../../src/memory/ledger.js';
import { parseMemoryArgs, runMemory } from '../../src/memory/memory-cli.js';
import { describeOnEveryStore } from './stores.js';

const NAMESPACE = { layer: 'project' as const, namespace: 'acme/app' };
const BEFORE = 'Run migrations before seeding the test database (evidence: npm run seed failed)';
const AFTER = 'Run migrations after seeding the test database (evidence: npm run seed passed)';

const now = () => 1;
const always = (finding: ContradictionFinding) => async () => finding;

const admit = (store: EventStore, content: string, over: Partial<AdmissionRequest> = {}) =>
  admitMemory({ store, judge: always('contradictory'), now, goalId: 'new/a', namespace: NAMESPACE, content, ...over });
const inForce = async (store: EventStore) =>
  foldMemoryLedger(await store.list()).active.map((record) => record.pointer.content);
const conflicts = async (store: EventStore) =>
  (await store.list({ type: 'memory-conflict' })) as Extract<FactoryEvent, { type: 'memory-conflict' }>[];

async function trust(store: EventStore, id: string): Promise<void> {
  for (const goalId of ['p/a', 'q/a']) {
    await creditUsedMemories({ stores: [store], goalId, memoriesUsed: [id], outcome: 'success', now });
  }
}

describeOnEveryStore('admitting a contradicting claim', (opened) => {
  let store: EventStore;
  let existing: string;
  beforeEach(async () => {
    store = opened();
    existing = (await admit(store, BEFORE, { goalId: 'old/a' })).id;
  });

  it('replaces an unproven claim with the newer one', async () => {
    expect(await admit(store, AFTER)).toMatchObject({ kind: 'admitted', superseded: [existing] });
    expect(await inForce(store)).toEqual([AFTER]);
    expect((await conflicts(store)).map((conflict) => conflict.resolution)).toEqual(['superseded']);
  });

  it('keeps a trusted claim and asks a person once a second tree dissents', async () => {
    await trust(store, existing);
    expect(await admit(store, AFTER, { goalId: 't1/a' })).toMatchObject({ kind: 'held', resolution: 'kept-existing' });
    // The same tree saying it again is not a second witness.
    expect(await admit(store, AFTER, { goalId: 't1/b' })).toMatchObject({ kind: 'held', resolution: 'kept-existing' });
    expect(await admit(store, AFTER, { goalId: 't2/a' })).toMatchObject({ kind: 'held', resolution: 'escalated' });
    const reported = (await conflicts(store)).length;
    expect(await admit(store, AFTER, { goalId: 't3/a' })).toMatchObject({ resolution: 'escalated' });
    expect(await conflicts(store)).toHaveLength(reported);
    expect(await inForce(store)).toEqual([BEFORE]);
  });

  it('holds a suspicion nobody settled for a person', async () => {
    for (const judge of [undefined, always('unsettled')]) {
      expect(await admit(store, AFTER, { judge })).toMatchObject({ kind: 'held', resolution: 'escalated' });
    }
    expect(await inForce(store)).toEqual([BEFORE]);
  });

  it('keeps both when the judge finds them compatible', async () => {
    expect(await admit(store, AFTER, { judge: always('compatible') })).toMatchObject({ kind: 'admitted', superseded: [] });
    expect(await inForce(store)).toEqual([BEFORE, AFTER]);
  });

  it('compares claims only within one namespace', async () => {
    await admit(store, AFTER, { namespace: { layer: 'project', namespace: 'acme/other' } });
    expect(await inForce(store)).toEqual([BEFORE, AFTER]);
  });

  it('writes one claim once, whoever repeats it', async () => {
    const reworded = 'Run migrations before seeding the test database. (evidence: a different run)';
    expect(await admit(store, reworded)).toEqual({ kind: 'known', id: existing });
    expect(memoryId(NAMESPACE, reworded)).toBe(existing);
    expect(await store.list({ type: 'memory-written' })).toHaveLength(1);
  });

  it.each([
    ['candidate', AFTER],
    ['existing', BEFORE],
  ] as const)('leaves only the %s in force when a person keeps it', async (keep, survivor) => {
    const held = await admit(store, AFTER, { judge: undefined });
    expect(openConflicts(foldMemoryLedger(await store.list()))).toHaveLength(1);

    const settled = await settleConflict({ store, candidateId: held.id, keep, by: 'an operator', goalId: 'operator:cli', now });
    expect(settled.ok).toBe(true);
    expect(await inForce(store)).toEqual([survivor]);
    expect(openConflicts(foldMemoryLedger(await store.list()))).toEqual([]);
    expect((await conflicts(store)).at(-1)).toMatchObject({ decidedBy: 'an operator' });

    // The claim the person ruled out does not return by being learned again.
    const ruledOut = keep === 'candidate' ? BEFORE : AFTER;
    expect(await admit(store, ruledOut, { goalId: 'later/a' })).toMatchObject({ kind: 'held', resolution: 'kept-existing' });
    expect(await inForce(store)).toEqual([survivor]);
  });
});

describe('admission under concurrency', () => {
  it('serialises two opposed writes in one process', async () => {
    const store = new InMemoryEventStore();
    await Promise.all([admit(store, BEFORE, { goalId: 'a/a' }), admit(store, AFTER, { goalId: 'b/a' })]);
    expect(await inForce(store)).toHaveLength(1);
  });

  it('catches an opposed claim another process wrote while it was deciding', async () => {
    const shared = new InMemoryEventStore();
    // Another process appends between this one's read and its write.
    const pointer = { ...NAMESPACE, id: memoryId(NAMESPACE, BEFORE), content: BEFORE, provenance: 'provisional' as const };
    let raced = false;
    const racing: EventStore = {
      list: (filter) => shared.list(filter),
      append: async (event) => {
        if (event.type === 'memory-written' && !raced) {
          raced = true;
          await shared.append({ type: 'memory-written', at: 1, goalId: 'other/a', pointer });
        }
        await shared.append(event);
      },
    };
    await admit(racing, AFTER);
    expect(await inForce(shared)).toEqual([AFTER]);
  });
});

describe('corellia memory', () => {
  const io = { out: [] as string[], log: (line: string) => io.out.push(line), error: (line: string) => io.out.push(line) };
  const run = (argv: string[], stores: EventStore[]) => {
    io.out = [];
    return runMemory(parseMemoryArgs(argv), stores, io, now);
  };

  it('shows a conflict and settles it in the store that holds it', async () => {
    const [project, shared] = [new InMemoryEventStore(), new InMemoryEventStore()];
    await admit(shared, BEFORE);
    const { id } = await admit(shared, AFTER, { judge: undefined });

    expect(await run(['conflicts'], [project, shared])).toBe(0);
    expect(io.out.join('\n')).toContain(id);
    expect(await run(['resolve', id, '--keep', 'candidate'], [project, shared])).toBe(2);
    expect(await run(['resolve', id, '--keep', 'candidate', '--by', 'an operator'], [project, shared])).toBe(0);
    expect(await inForce(shared)).toEqual([AFTER]);
    expect(await project.list()).toEqual([]);

    expect(await run(['list', '--retired'], [project, shared])).toBe(0);
    expect(io.out.join('\n')).toContain(`contradicted → ${id}`);
    expect(await run(['resolve', id, '--keep', 'candidate', '--by', 'an operator'], [project, shared])).toBe(1);
    expect(await run(['forget'], [project, shared])).toBe(2);
  });
});
