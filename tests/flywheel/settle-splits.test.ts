import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { settleSplits, type FinishedSplit } from '../../src/flywheel/settle-splits.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';

const ROOT = 'deliver-intent:production:area-code:text => map-repo, implement(1)';
const NESTED = 'map-repo:production:whole-repo:empty => deep-dive-region+';

const split = (goalId: string, pattern: string, delivered: boolean): FinishedSplit => ({ goalId, pattern, delivered });

async function settle(splits: FinishedSplit[], treeDelivered: boolean, store = new InMemoryEventStore()) {
  const patterns = new InMemoryPatternStore();
  await settleSplits({ splits, rootGoalId: 'job', treeDelivered, startedAt: 100, patterns, store, now: () => 200 });
  const counts = (await patterns.list()).map(({ shape, successes, failures }) => [shape, successes, failures]);
  return { counts, recorded: await store.list({ type: 'pattern-recorded' }) };
}

function parked(goalId: string, at: number) {
  const brief = { question: 'Which plan?', options: ['a'], links: [], deadlineMs: 1, onTimeout: 'deny' as const };
  return { type: 'blocked' as const, at, goalId, brief, resolution: 'park' as const };
}

afterEach(() => vi.restoreAllMocks());

describe('settleSplits', () => {
  it('counts every split of a tree that delivered, in the store and in the log', async () => {
    const { counts, recorded } = await settle([split('job/map', NESTED, true), split('job', ROOT, true)], true);
    expect(counts).toEqual([[ROOT, 1, 0], [NESTED, 1, 0]]);
    expect(recorded).toMatchObject([
      { goalId: 'job/map', shape: NESTED, outcome: 'success' },
      { goalId: 'job', shape: ROOT, outcome: 'success' },
    ]);
  });

  it('counts against the root split when the tree is refused after its children passed', async () => {
    const { counts } = await settle([split('job/map', NESTED, true), split('job', ROOT, true)], false);
    // The nested split did its own part, so the failure says nothing about it.
    expect(counts).toEqual([[ROOT, 0, 1]]);
  });

  it('counts one tree once for a split several of its goals used, and a failure outweighs', async () => {
    const twice = await settle([split('job/a', NESTED, true), split('job/b', NESTED, true)], true);
    expect(twice.counts).toEqual([[NESTED, 1, 0]]);
    const mixed = await settle([split('job/a', NESTED, true), split('job/b', NESTED, false)], true);
    expect(mixed.counts).toEqual([[NESTED, 0, 1]]);
  });

  it('does not count a failure while this run of the tree waits for a person', async () => {
    const store = new InMemoryEventStore();
    await store.append(parked('job/map', 150));
    expect((await settle([split('job', ROOT, false)], false, store)).counts).toEqual([]);

    const elsewhere = new InMemoryEventStore();
    await elsewhere.append(parked('job', 50)); // an earlier run of the same job
    await elsewhere.append(parked('job-2', 150)); // another job
    expect((await settle([split('job', ROOT, false)], false, elsewhere)).counts).toEqual([[ROOT, 0, 1]]);
  });

  it('never fails a finished tree over its bookkeeping', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { counts, recorded } = await settle([split('job', 'not a key', true)], true);
    expect(counts).toEqual([]);
    expect(recorded).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });
});
