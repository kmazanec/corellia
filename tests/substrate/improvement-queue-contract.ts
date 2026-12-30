/**
 * How every job queue runs the improvement loop (ADR-027, ADR-056): improvement
 * work is queued once per run, yields to product work, and is bounded by its
 * repo's standing envelope, however many workers are asking.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { JOB_LEASE_MS, MAX_JOB_ATTEMPTS, type JobRecord } from '../../src/contract/jobs.js';
import { commission, type QueueHarness } from './job-queue-contract.js';

const HOUR = 3_600_000;

export function describeImprovementQueueContract(name: string, make: () => Promise<QueueHarness>, opts: { skip?: boolean } = {}): void {
  describe.skipIf(opts.skip ?? false)(`improvement queue contract: ${name}`, () => {
    const R = 'acme/factory';
    const workers = ['w1', 'w2'];
    let h: QueueHarness;
    let t: number;
    const at = (ms: number) => {
      t = ms;
      h.setNow(ms);
    };

    beforeEach(async () => {
      h = await make();
      at(1_000_000);
      for (const id of workers) await h.link.register({ id, repos: [R], host: 'h' });
    });
    afterEach(async () => {
      await h.close();
    });

    /** Both workers ask at once; the job each one got. */
    const race = async (): Promise<(JobRecord | null)[]> =>
      (await Promise.all(workers.map((id) => h.link.claim(id, [R])))).map((c) => c?.job ?? null);
    const claim = async (id = 'w1'): Promise<JobRecord | null> => (await h.link.claim(id, [R]))?.job ?? null;
    const enqueueImprovement = async (scope: string, ceilingUsd?: number): Promise<string> => {
      const input = { ...commission([scope]), ...(ceilingUsd !== undefined ? { spendCeilingUsd: ceilingUsd } : {}) };
      await h.queue.enqueue(input, R, { kind: 'improvement' });
      return input.id;
    };
    const spentUsd = async () => (await h.envelope(R))?.spentUsd;
    const holdOn = async (jobId: string) => (await h.link.holds()).find((x) => x.jobId === jobId)?.reason;

    it('queues one improvement job per run, which waits for product work and stops with the envelope', async () => {
      await h.link.setEnvelope(R, { limitUsd: 5, periodMs: null });
      const [first, second] = [commission(['src/a']), commission(['src/b'])];
      await h.queue.enqueue(first, R);
      at(t + 1);
      await h.queue.enqueue(second, R);
      const [origin] = (await race()).filter((j) => j?.id === first.id);

      const fix = commission([], 'fix the factory');
      const minted = await Promise.all([h.link.mintImprovement(origin!, fix, R), h.link.mintImprovement(origin!, fix, R)]);
      expect(minted.sort()).toEqual(['already-queued', 'queued']);
      expect(await h.queue.get(fix.id)).toMatchObject({ kind: 'improvement', state: 'queued', repo: R, title: 'fix the factory' });

      await h.link.finish(first.id, origin!.workerId!, 'failed', 'blocked');
      expect(await claim(origin!.workerId!)).toBeNull();
      expect(await holdOn(fix.id)).toBe('waiting-on-product');
      const other = workers.find((w) => w !== origin!.workerId)!;
      await h.link.finish(second.id, other, 'done');

      const won = (await race()).filter((j) => j !== null);
      expect(won).toMatchObject([{ id: fix.id, input: { spendCeilingUsd: 5 } }]);
      await h.spend(fix.id, 5.25);
      await h.link.finish(fix.id, won[0]!.workerId!, 'done');
      expect(await spentUsd()).toBeCloseTo(5.25);

      const next = commission([], 'next');
      expect(await h.link.mintImprovement({ ...origin!, id: 'later' }, next, R)).toBe('queued');
      expect(await race()).toEqual([null, null]);
      expect(await holdOn(next.id)).toBe('envelope-empty');

      await h.link.setEnvelope(R, { limitUsd: 8, periodMs: null });
      expect((await race()).filter((j) => j !== null)).toMatchObject([{ id: next.id, input: { spendCeilingUsd: 2.75 } }]);
    });

    it('does not let two workers draw the same dollars at once', async () => {
      await h.link.setEnvelope(R, { limitUsd: 5, periodMs: null });
      const jobs = [await enqueueImprovement('src/a', 4), await enqueueImprovement('src/b', 4)];

      const won = (await race()).filter((j) => j !== null);
      expect(won).toHaveLength(1);
      const [winner] = won;
      const loser = jobs.find((id) => id !== winner!.id)!;
      const idle = workers.find((w) => w !== winner!.workerId)!;
      expect(await holdOn(loser)).toBe('envelope-empty');

      // The finish and the claim race: whichever lands first, the claim never sees dollars that are already gone.
      await h.spend(winner!.id, 4);
      const [, early] = await Promise.all([h.link.finish(winner!.id, winner!.workerId!, 'done'), claim(idle)]);
      expect(early).toBeNull();
      expect(await claim(idle)).toBeNull();

      await h.link.setEnvelope(R, { limitUsd: 8, periodMs: null });
      expect((await claim(idle))?.id).toBe(loser);
    });

    it('needs a new job\'s whole ceiling, and resumes a started one on what is left', async () => {
      await h.link.setEnvelope(R, { limitUsd: 5, periodMs: null });
      const job = await enqueueImprovement('src/a', 6);
      expect(await claim()).toBeNull();

      await h.link.setEnvelope(R, { limitUsd: 7, periodMs: null });
      expect(await claim()).toMatchObject({ id: job, input: { spendCeilingUsd: 6 } });
      await h.spend(job, 2);
      await h.link.park(job, 'w1', { question: 'q?', options: [], deadline: t + HOUR });
      await h.queue.answer(job, 'a');
      await h.link.setEnvelope(R, { limitUsd: 5, periodMs: null });
      expect(await claim()).toMatchObject({ id: job, input: { spendCeilingUsd: 3 } });
      expect((await h.queue.get(job))?.input.spendCeilingUsd).toBe(6);
    });

    it('charges every dollar once across parks, lost workers, interruptions, and the last failed claim', async () => {
      await h.link.setEnvelope(R, { limitUsd: 100, periodMs: null });
      const job = await enqueueImprovement('src/a');
      await claim();
      await h.spend(job, 1);
      await h.link.park(job, 'w1', { question: 'q?', options: [], deadline: t + HOUR });
      expect(await spentUsd()).toBe(1);

      await h.queue.answer(job, 'a');
      await claim();
      await h.spend(job, 2);
      at(t + JOB_LEASE_MS + 1);
      expect(await claim('w2')).toMatchObject({ id: job, attempts: MAX_JOB_ATTEMPTS });
      expect(await spentUsd()).toBe(3);
      await h.link.finish(job, 'w1', 'done');
      expect(await spentUsd()).toBe(3);

      await h.spend(job, 4);
      at(t + JOB_LEASE_MS + 1);
      expect(await claim()).toBeNull();
      expect((await h.queue.get(job))?.state).toBe('failed');
      expect(await spentUsd()).toBe(7);

      const interrupted = await enqueueImprovement('src/a');
      await claim();
      await h.spend(interrupted, 8);
      await h.link.finish(interrupted, 'w1', 'interrupted');
      expect(await spentUsd()).toBe(15);
    });

    it('charges once what a run spent after it lost its job, whether or not the job has ended since', async () => {
      await h.link.setEnvelope(R, { limitUsd: 100, periodMs: null });
      const job = await enqueueImprovement('src/a');
      await claim();
      await h.spend(job, 1);
      at(t + JOB_LEASE_MS + 1);
      await claim('w2');
      await h.spend(job, 2); // w1, before it stopped
      await h.link.letGo(job, 'w1');
      expect(await spentUsd()).toBe(1); // w2's run is not over, and its end counts the rest
      await h.link.finish(job, 'w2', 'done');
      expect(await spentUsd()).toBe(3);

      const ended = await enqueueImprovement('src/a');
      await claim();
      at(t + JOB_LEASE_MS + 1);
      await claim('w2');
      await h.link.finish(ended, 'w2', 'done');
      await h.spend(ended, 4); // w1, still finishing a call
      for (let told = 0; told < 2; told += 1) await h.link.letGo(ended, 'w1');
      expect(await spentUsd()).toBe(7);
      expect((await h.queue.get(ended))?.state).toBe('done');
    });

    it('charges product and maintenance work to no envelope', async () => {
      await h.link.setEnvelope(R, { limitUsd: 5, periodMs: null });
      for (const kind of ['product', 'maintenance'] as const) {
        const input = commission(['src/a']);
        await h.queue.enqueue(input, R, { kind });
        expect((await claim())?.id).toBe(input.id);
        await h.spend(input.id, 3);
        await h.link.finish(input.id, 'w1', 'done');
      }
      expect(await spentUsd()).toBe(0);
    });

    it('starts each period with nothing spent and carries nothing over', async () => {
      const opened = t;
      await h.link.setEnvelope(R, { limitUsd: 5, periodMs: HOUR });
      const first = await enqueueImprovement('src/a');
      await claim();
      await h.spend(first, 9);
      await h.link.finish(first, 'w1', 'done');
      const second = await enqueueImprovement('src/a');
      at(opened + HOUR - 1);
      expect(await claim()).toBeNull();

      at(opened + 3 * HOUR + 5);
      await h.link.heartbeat('w1');
      expect(await holdOn(second)).toBeUndefined();
      expect(await claim()).toMatchObject({ id: second, input: { spendCeilingUsd: 5 } });
      await h.spend(second, 1);
      await h.link.finish(second, 'w1', 'done');
      expect(await h.envelope(R)).toEqual({ limitUsd: 5, periodMs: HOUR, spentUsd: 1, periodStart: opened + 3 * HOUR });
    });

    it('keeps the dollars already spent when the operator changes the terms', async () => {
      await h.link.setEnvelope(R, { limitUsd: 5, periodMs: null });
      const job = await enqueueImprovement('src/a');
      await claim();
      await h.spend(job, 3);
      await h.link.finish(job, 'w1', 'done');
      at(t + 10 * HOUR);
      await h.link.setEnvelope(R, { limitUsd: 4, periodMs: HOUR });
      expect(await h.envelope(R)).toEqual({ limitUsd: 4, periodMs: HOUR, spentUsd: 3, periodStart: t });
    });

    it('mints nothing from improvement work, from another org\'s run, or without an envelope', async () => {
      const run = async (repo: string, enqueueOpts: Parameters<QueueHarness['queue']['enqueue']>[2]) => {
        const input = commission(['src']);
        await h.queue.enqueue(input, repo, enqueueOpts);
        return (await h.queue.get(input.id))!;
      };
      const product = await run('acme/shop', { orgId: 'acme' });
      const fix = commission([], 'fix');
      await h.registerRepo(R, { orgId: 'acme', status: 'ready' });
      expect(await h.link.mintImprovement(product, fix, R)).toBe('no-envelope');

      await h.link.setEnvelope(R, { limitUsd: 5, periodMs: null });
      expect(await h.link.mintImprovement(await run(R, { kind: 'improvement' }), fix, R)).toBe('own-failure');
      expect(await h.link.mintImprovement(await run('other/shop', { orgId: 'other' }), fix, R)).toBe('other-org');
      expect(await h.queue.get(fix.id)).toBeNull();

      expect(await h.link.mintImprovement(product, fix, R)).toBe('queued');
      expect(await h.queue.get(fix.id)).toMatchObject({ orgId: 'acme', repo: R });
    });
  });
}
