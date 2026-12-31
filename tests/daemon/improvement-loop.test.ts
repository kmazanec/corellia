/**
 * A worker's part in the improvement loop, end to end over a real queue: a job
 * that finishes with blockers leaves one bounded improvement job behind, and
 * that job runs, is charged, and mints nothing.
 */

import { describe, expect, it, vi } from 'vitest';

import type { StandingEnvelope } from '../../src/contract/brief.js';
import type { Goal } from '../../src/contract/goal.js';
import type { ImprovementQueue } from '../../src/contract/jobs.js';
import type { Report } from '../../src/contract/report.js';
import { openImprovementLoop, ownRepoEnvelope } from '../../src/daemon/improvement-loop.js';
import { WorkerLoop } from '../../src/daemon/worker-loop.js';
import type { Engine } from '../../src/engine/engine.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { treeSpendUsd } from '../../src/eventlog/tree-spend.js';
import { Listener } from '../../src/listener/listener.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';

const FACTORY = 'acme/factory';
const PRODUCT = 'acme/shop';
const envelope: StandingEnvelope = {
  budget: { attempts: 2, tokens: 9, toolCalls: 9, wallClockMs: 9 },
  spendCeilingUsd: 3,
  perTreeCeilingUsd: 2,
};
const input = (id: string) => ({ id, title: id, spec: {}, scope: ['src'], budget: envelope.budget });

/** One worker serving both repos, whose every run costs $1.50 and ends blocked. */
async function blockedFleet() {
  const store = new InMemoryEventStore();
  const queue = new MemoryJobQueue({ spentUsd: (id) => treeSpendUsd(store, id) });
  const ran: Goal[] = [];
  const engine = {
    async run(goal: Goal): Promise<Report> {
      ran.push(goal);
      await store.append({ type: 'produced', at: 1, goalId: goal.id, usage: { promptTokens: 1, completionTokens: 1, costUsd: 1.5 } });
      return { artifact: null, proof: [], lessons: [], memoriesUsed: [], blockers: ['skill gap', 'bad eval'], findings: [], learned: '' };
    },
  } as unknown as Engine;
  let loop: WorkerLoop | undefined;
  const mintImprovement = await openImprovementLoop({
    queue,
    store,
    factoryRepo: FACTORY,
    envelope,
    periodMs: null,
    currentJob: () => loop?.current ?? null,
    log: () => {},
  });
  const listener = new Listener({ engine, store, mintImprovement: mintImprovement! });
  const repos = [PRODUCT, FACTORY];
  loop = new WorkerLoop({ id: 'w', repos, host: 'h', link: queue, listener, store, log: () => {} });
  await queue.register({ id: 'w', repos, host: 'h' });
  return { store, queue, ran, loop };
}

describe('openImprovementLoop', () => {
  it('turns a blocked job into one improvement job on the factory\'s repo, run inside the envelope', async () => {
    const { store, queue, ran, loop } = await blockedFleet();
    await queue.enqueue(input('job-1'), PRODUCT);
    await loop.tick();

    expect(await queue.get('improve-job-1')).toMatchObject({
      repo: FACTORY,
      kind: 'improvement',
      state: 'queued',
      input: { rootType: 'improve-factory', budget: envelope.budget, spendCeilingUsd: 2 },
    });
    const routed = await store.list({ type: 'blocker-routed' });
    expect(routed).toMatchObject([
      { goalId: 'job-1', blocker: 'skill gap', commissionId: 'improve-job-1' },
      { goalId: 'job-1', blocker: 'bad eval', commissionId: 'improve-job-1' },
    ]);

    await loop.tick();
    expect(ran.map((g) => [g.type, g.spendCeilingUsd])).toEqual([['deliver-intent', undefined], ['improve-factory', 2]]);
    expect(queue.envelope(FACTORY)?.spentUsd).toBe(1.5);
    expect((await queue.list()).map((j) => [j.id, j.state])).toEqual(
      expect.arrayContaining([['job-1', 'failed'], ['improve-job-1', 'failed']]),
    );
    expect(await queue.list()).toHaveLength(2);

    // $1.50 of $3 is left, short of the $2 a new tree needs.
    await queue.enqueue(input('job-2'), PRODUCT);
    await loop.tick();
    expect(await loop.tick()).toBe('idle');
    expect(await queue.holds()).toMatchObject([{ jobId: 'improve-job-2', reason: 'envelope-empty' }]);
  });

  it('leaves the finished job\'s outcome alone when minting fails', async () => {
    const queue: ImprovementQueue = {
      setEnvelope: async () => {},
      mintImprovement: async () => {
        throw new Error('database gone');
      },
    };
    const store = new InMemoryEventStore();
    const jobs = new MemoryJobQueue();
    await jobs.enqueue(input('job-1'), PRODUCT);
    const job = (await jobs.get('job-1'))!;
    const log = vi.fn();
    const mint = await openImprovementLoop({
      queue, store, factoryRepo: FACTORY, envelope: undefined, periodMs: null, currentJob: () => job, log,
    });
    await expect(mint!('job-1', ['gap'])).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('database gone'));
    expect(await store.list({ type: 'blocker-routed' })).toEqual([]);
  });

  it('is off, and says so, until the factory\'s own repo is named', async () => {
    const queue = new MemoryJobQueue();
    const log = vi.fn();
    const opts = { queue, store: new InMemoryEventStore(), envelope, periodMs: null, currentJob: () => null, log };
    expect(await openImprovementLoop({ ...opts, factoryRepo: undefined })).toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('FACTORY_REPO_SLUG'));
  });
});

describe('ownRepoEnvelope', () => {
  it('gives the single daemon an envelope only when it builds in the factory\'s own repo', () => {
    const warn = vi.fn();
    expect(ownRepoEnvelope(envelope, { bound: FACTORY, factory: FACTORY }, warn)).toBe(envelope);
    expect(ownRepoEnvelope(undefined, { bound: PRODUCT, factory: undefined }, warn)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    expect(ownRepoEnvelope(envelope, { bound: PRODUCT, factory: FACTORY }, warn)).toBeUndefined();
    expect(ownRepoEnvelope(envelope, { bound: null, factory: undefined }, warn)).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
