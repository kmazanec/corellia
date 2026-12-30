/**
 * The behaviour every job-queue implementation must share (ADR-051). Each
 * implementation's test file calls {@link describeJobQueueContract} with a
 * factory; the memory queue is the reference, the Postgres queues must match it.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CommissionInput } from '../../src/contract/brief.js';
import type { FactoryEvent } from '../../src/contract/events.js';
import {
  ANY_REPO,
  JOB_LEASE_MS,
  MAX_JOB_ATTEMPTS,
  type HoldReporter,
  type ImprovementQueue,
  type JobHoldReason,
  type JobKind,
  type JobQueue,
  type WorkerLink,
} from '../../src/contract/jobs.js';
import { DEFERRAL_DELAYS_MS } from '../../src/substrate/deferral.js';
import type { CapHolder } from '../../src/substrate/memory-spend.js';
import type { Envelope } from '../../src/substrate/standing-envelope.js';

export interface QueueHarness {
  queue: JobQueue;
  link: WorkerLink & ImprovementQueue & HoldReporter;
  /** Set the wall clock both sides read. */
  setNow(ms: number): void;
  /** Put a repo in the registry, or change its entry. */
  registerRepo(repo: string, registration: { orgId: string; status: string }): Promise<void>;
  /** The repo's standing envelope as stored. */
  envelope(repo: string): Promise<Envelope | null>;
  /** Cap what an org, one of its users, or its use of the operator's key may spend a month; null lifts the cap. */
  setSpendCap(orgId: string, holder: CapHolder, capUsd: number | null): Promise<void>;
  /** Log a model call by a goal under `jobId`'s tree that cost `usd`. */
  spend(jobId: string, usd: number): Promise<void>;
  close(): Promise<void>;
}

let seq = 0;
/** A commission with a unique id, so suites can share one database. */
export function commission(scope: string[], title = 'job'): CommissionInput {
  seq += 1;
  return {
    id: `jq-${process.pid}-${Date.now().toString(36)}-${seq}`,
    title,
    spec: { description: title },
    scope,
    budget: { attempts: 3, tokens: 1000, toolCalls: 10, wallClockMs: 60_000 },
  };
}

/** The event a goal under `jobId`'s tree logs for a model call that cost `usd`. */
export function modelCall(jobId: string, usd: number): FactoryEvent {
  return { type: 'produced', at: 1, goalId: `${jobId}/build`, usage: { promptTokens: 1, completionTokens: 1, costUsd: usd } };
}

export function describeJobQueueContract(name: string, make: () => Promise<QueueHarness>, opts: { skip?: boolean } = {}): void {
  describe.skipIf(opts.skip ?? false)(`job queue contract: ${name}`, () => {
    let h: QueueHarness;
    let t: number;
    const repo = () => `repo-${seq}-${t}`;
    let R: string;
    const at = (ms: number) => {
      t = ms;
      h.setNow(ms);
    };

    beforeEach(async () => {
      h = await make();
      at(1_000_000);
      R = repo();
      await h.link.register({ id: `w1-${R}`, repos: [R], host: 'h1' });
      await h.link.register({ id: `w2-${R}`, repos: [R], host: 'h2' });
    });
    afterEach(async () => {
      await h.close();
    });

    const w1 = () => `w1-${R}`;
    const w2 = () => `w2-${R}`;

    it('records what a job is for and on whose behalf it runs', async () => {
      const plain = commission(['src/a']);
      const owned = commission(['src/b']);
      await h.queue.enqueue(plain, R);
      await h.queue.enqueue(owned, R, { kind: 'improvement', orgId: 'org-1', commissionedBy: 'octocat' });

      expect(await h.queue.get(plain.id)).toMatchObject({
        kind: 'product',
        orgId: null,
        commissionedBy: null,
        keySource: null,
      });
      expect(await h.queue.get(owned.id)).toMatchObject({
        kind: 'improvement',
        orgId: 'org-1',
        commissionedBy: 'octocat',
      });
    });

    it('queues a job once and refuses a duplicate id', async () => {
      const c = commission(['src/a']);
      const first = await h.queue.enqueue(c, R);
      expect(first).toMatchObject({ ok: true, job: { id: c.id, state: 'queued', repo: R, attempts: 0 } });
      expect(await h.queue.enqueue(c, R)).toMatchObject({ ok: false, error: 'conflict' });
      expect((await h.queue.get(c.id))?.input).toEqual(c);
    });

    it('hands out the oldest job for a served repo only', async () => {
      const a = commission(['src/a']);
      at(t + 1);
      const b = commission(['src/b']);
      await h.queue.enqueue(a, R);
      at(t + 1);
      await h.queue.enqueue(b, R);
      await h.queue.enqueue(commission(['src/c']), `${R}-other`);

      const claimed = await h.link.claim(w1(), [R]);
      expect(claimed).toMatchObject({ job: { id: a.id, state: 'running', workerId: w1(), attempts: 1 }, resume: null });
      expect(claimed!.job.leaseUntil).toBe(t + JOB_LEASE_MS);
      expect((await h.queue.workers()).find((w) => w.id === w1())?.currentJobId).toBe(a.id);
    });

    it('skips a job whose scope overlaps one already running on the same repo', async () => {
      const a = commission(['src/a']);
      const overlapping = commission(['src/a/deep']);
      const disjoint = commission(['src/b']);
      for (const c of [a, overlapping, disjoint]) {
        at(t + 1);
        await h.queue.enqueue(c, R);
      }
      expect((await h.link.claim(w1(), [R]))?.job.id).toBe(a.id);
      expect((await h.link.claim(w2(), [R]))?.job.id).toBe(disjoint.id);
      await h.link.finish(a.id, w1(), 'done');
      expect((await h.link.claim(w1(), [R]))?.job.id).toBe(overlapping.id);
    });

    it('parks, takes an answer, and resumes only on the worker holding the worktree', async () => {
      const c = commission(['src/p']);
      await h.queue.enqueue(c, R);
      await h.link.claim(w1(), [R]);
      const brief = { question: 'Keep the API?', options: ['yes', 'no'], deadline: t + 10_000 };
      await h.link.park(c.id, w1(), brief);
      expect(await h.queue.get(c.id)).toMatchObject({ state: 'parked', brief, affinityWorkerId: w1() });
      expect(await h.link.claim(w1(), [R])).toBeNull();

      expect(await h.queue.answer(c.id, 'yes', 'octocat')).toMatchObject({ ok: true, job: { state: 'queued', answer: 'yes', answeredBy: 'octocat' } });
      expect(await h.link.claim(w2(), [R])).toBeNull();
      const resumed = await h.link.claim(w1(), [R]);
      expect(resumed).toMatchObject({ job: { id: c.id, state: 'running', attempts: 2 }, resume: { question: 'Keep the API?', answer: 'yes', by: 'octocat' } });
      expect(resumed!.job).toMatchObject({ brief: null, answer: null, answeredBy: null });
    });

    it('lets any worker resume an answered park once its holder has left or gone silent', async () => {
      const left = commission(['src/left']);
      const silent = commission(['src/silent']);
      for (const c of [left, silent]) {
        at(t + 1);
        await h.queue.enqueue(c, R);
        expect((await h.link.claim(w1(), [R]))?.job.id).toBe(c.id);
        await h.link.park(c.id, w1(), { question: 'q?', options: [], deadline: t + 10 * JOB_LEASE_MS });
      }
      for (const c of [left, silent]) await h.queue.answer(c.id, 'a');
      await h.link.register({ id: `w3-${R}`, repos: [R], host: 'h3' });
      expect(await h.link.claim(`w3-${R}`, [R])).toBeNull();

      at(t + JOB_LEASE_MS + 1);
      await h.link.heartbeat(`w3-${R}`);
      const first = await h.link.claim(`w3-${R}`, [R]);
      expect(first).toMatchObject({ job: { id: left.id }, resume: { question: 'q?', answer: 'a' } });

      await h.link.heartbeat(w1());
      await h.link.finish(left.id, `w3-${R}`, 'done');
      expect(await h.link.claim(`w3-${R}`, [R])).toBeNull();
      await h.link.deregister(w1());
      expect((await h.link.claim(`w3-${R}`, [R]))?.job.id).toBe(silent.id);
    });

    it("keeps the operator's answer with a job whose worker is lost, or puts it off, after claiming it", async () => {
      const c = commission(['src/kept']);
      await h.queue.enqueue(c, R);
      await h.link.claim(w1(), [R]);
      await h.link.park(c.id, w1(), { question: 'q?', options: ['a', 'b'], deadline: t + 100 * JOB_LEASE_MS });
      await h.queue.answer(c.id, 'a', 'octocat');
      await h.link.deregister(w1());
      const resume = { question: 'q?', answer: 'a', by: 'octocat', parkedOn: w1() };
      expect((await h.link.claim(w2(), [R]))?.resume).toEqual(resume);

      at(t + JOB_LEASE_MS + 1);
      expect((await h.link.claim(w2(), [R]))?.resume).toEqual(resume);

      expect(await h.link.defer(c.id, w2(), 'GitHub is down')).toBe('deferred');
      expect(await h.queue.get(c.id)).toMatchObject({ state: 'queued', answer: 'a', affinityWorkerId: w1() });
      at(t + DEFERRAL_DELAYS_MS[0]!);
      expect((await h.link.claim(w2(), [R]))?.resume).toEqual(resume);

      await h.link.finish(c.id, w2(), 'done');
      expect(await h.queue.get(c.id)).toMatchObject({ state: 'done', answer: null, brief: null });
    });

    it('puts off a job an outage stopped, longer each time, and blocks it when the tries run out', async () => {
      const c = commission(['src/off'], 'put off');
      await h.queue.enqueue(c, R);
      for (const delay of DEFERRAL_DELAYS_MS) {
        expect((await h.link.claim(w1(), [R]))?.job).toMatchObject({ id: c.id, attempts: 1, detail: null });
        expect(await h.link.defer(c.id, w1(), 'GitHub is down')).toBe('deferred');
        expect(await h.queue.get(c.id)).toMatchObject({ state: 'queued', attempts: 0, detail: 'GitHub is down', leaseUntil: null });
        expect((await h.queue.workers()).find((w) => w.id === w1())?.currentJobId).toBeNull();

        at(t + delay - 1);
        await h.link.heartbeat(w1());
        expect(await h.link.claim(w1(), [R])).toBeNull();
        expect((await h.link.holds()).find((x) => x.jobId === c.id)).toMatchObject({
          reason: 'deferred',
          detail: `GitHub is down. Trying again at ${new Date(t + 1).toISOString()}.`,
        });
        at(t + 1);
      }
      await h.link.claim(w1(), [R]);
      expect(await h.link.defer(c.id, w1(), 'GitHub is down')).toBe('blocked');
      expect(await h.queue.get(c.id)).toMatchObject({ state: 'blocked', detail: expect.stringMatching(/^GitHub is down \(still failing after 7 tries/) as string });
    });

    it('counts only outages in a row: a job that ran far enough to park starts over', async () => {
      const c = commission(['src/row']);
      await h.queue.enqueue(c, R);
      for (const delay of DEFERRAL_DELAYS_MS) {
        await h.link.claim(w1(), [R]);
        await h.link.defer(c.id, w1(), 'down');
        at(t + delay);
      }
      await h.link.claim(w1(), [R]);
      await h.link.park(c.id, w1(), { question: 'q?', options: [], deadline: t + JOB_LEASE_MS });
      await h.queue.answer(c.id, 'a');
      await h.link.claim(w1(), [R]);
      expect(await h.link.defer(c.id, w1(), 'down')).toBe('deferred');
    });

    it('refuses answers and cancels that do not fit the state', async () => {
      const c = commission(['src/x']);
      expect(await h.queue.answer('missing-job', 'x')).toMatchObject({ ok: false, error: 'not-found' });
      await h.queue.enqueue(c, R);
      expect(await h.queue.answer(c.id, 'x')).toMatchObject({ ok: false, error: 'conflict' });
      await h.link.claim(w1(), [R]);
      expect(await h.queue.cancel(c.id)).toMatchObject({ ok: false, error: 'conflict' });

      const d = commission(['src/y']);
      await h.queue.enqueue(d, R);
      expect(await h.queue.cancel(d.id)).toMatchObject({ ok: true, job: { state: 'cancelled' } });
      expect(await h.link.claim(w2(), [R])).toBeNull();
    });

    it('records a finish from the holder and ignores one from a worker that lost the lease', async () => {
      const c = commission(['src/f']);
      await h.queue.enqueue(c, R);
      await h.link.claim(w1(), [R]);
      await h.link.finish(c.id, w2(), 'done');
      expect((await h.queue.get(c.id))?.state).toBe('running');
      await h.link.finish(c.id, w1(), 'failed', 'typecheck failed');
      expect(await h.queue.get(c.id)).toMatchObject({ state: 'failed', detail: 'typecheck failed', leaseUntil: null });
      expect((await h.queue.workers()).find((w) => w.id === w1())?.currentJobId).toBeNull();
    });

    it('extends the lease on heartbeat and reclaims a lapsed one, up to the attempt cap', async () => {
      const c = commission(['src/l']);
      await h.queue.enqueue(c, R);
      await h.link.claim(w1(), [R]);
      at(t + JOB_LEASE_MS - 1);
      await h.link.heartbeat(w1());
      expect((await h.queue.get(c.id))?.leaseUntil).toBe(t + JOB_LEASE_MS);
      expect(await h.link.claim(w2(), [R])).toBeNull();

      for (let n = 2; n <= MAX_JOB_ATTEMPTS; n++) {
        at(t + JOB_LEASE_MS + 1);
        const again = await h.link.claim(w2(), [R]);
        expect(again).toMatchObject({ job: { id: c.id, workerId: w2(), attempts: n } });
      }
      at(t + JOB_LEASE_MS + 1);
      expect(await h.link.claim(w2(), [R])).toBeNull();
      expect(await h.queue.get(c.id)).toMatchObject({ state: 'failed', detail: `lease lost after ${MAX_JOB_ATTEMPTS} claims` });
    });

    it('tells a worker on every heartbeat whether it still has its job, and gives a lost one back to nobody', async () => {
      const c = commission(['src/lost']);
      await h.queue.enqueue(c, R);
      expect(await h.link.heartbeat(w1())).toBe(false); // nothing claimed yet
      await h.link.claim(w1(), [R]);
      expect(await h.link.heartbeat(w1())).toBe(true);
      at(t + JOB_LEASE_MS + 1); // late, but nobody has taken it
      expect(await h.link.heartbeat(w1())).toBe(true);

      at(t + JOB_LEASE_MS + 1);
      expect((await h.link.claim(w2(), [R]))?.job.id).toBe(c.id);
      const taken = await h.queue.get(c.id);
      at(t + 1);
      expect(await h.link.heartbeat(w1())).toBe(false);
      await h.link.finish(c.id, w1(), 'done');
      await h.link.letGo(c.id, w1());
      expect(await h.queue.get(c.id)).toEqual(taken);
      expect((await h.queue.workers()).find((w) => w.id === w1())?.currentJobId).toBeNull();
      expect(await h.link.heartbeat(w2())).toBe(true);
      await h.link.finish(c.id, w2(), 'done');
      expect(await h.link.heartbeat(w2())).toBe(false);
    });

    it('lets the lease of a job run out once its worker has let go of it', async () => {
      const c = commission(['src/let-go']);
      await h.queue.enqueue(c, R);
      await h.link.claim(w1(), [R]);
      await h.link.letGo(c.id, w1());
      expect(await h.link.heartbeat(w1())).toBe(false);
      expect(await h.link.claim(w2(), [R])).toBeNull();
      at(t + JOB_LEASE_MS + 1);
      expect((await h.link.claim(w2(), [R]))?.job).toMatchObject({ id: c.id, attempts: 2 });
    });

    it('sweeps parks past their deadline to blocked', async () => {
      const c = commission(['src/s']);
      await h.queue.enqueue(c, R);
      await h.link.claim(w1(), [R]);
      await h.link.park(c.id, w1(), { question: 'q', options: [], deadline: t + 100 });
      expect(await h.link.sweepExpiredParks(t + 99)).toEqual([]);
      const swept = await h.link.sweepExpiredParks(t + 100);
      expect(swept.map((j) => j.id)).toContain(c.id);
      expect(await h.queue.get(c.id)).toMatchObject({ state: 'blocked', affinityWorkerId: null });
    });

    /** The reason each held job is held, by title. */
    const holds = async (): Promise<Record<string, JobHoldReason>> => {
      const titles = new Map((await h.queue.list()).map((j) => [j.id, j.title]));
      return Object.fromEntries((await h.link.holds()).map((x) => [titles.get(x.jobId), x.reason]));
    };

    it('runs jobs on a registered repo only while it is ready, and an org\'s jobs only on its own repo', async () => {
      const enqueue = (title: string, repo: string, orgId?: string) =>
        h.queue.enqueue(commission([`src/${title}`], title), repo, orgId === undefined ? {} : { orgId });
      await enqueue('ours', R, 'org-1');
      expect(await h.link.claim(w1(), [R])).toBeNull();
      expect(await holds()).toEqual({ ours: 'repo-not-ready' });

      await h.registerRepo(R, { orgId: 'org-1', status: 'cloning' });
      await enqueue('unowned', R);
      expect(await h.link.claim(w1(), [R])).toBeNull();
      expect(await holds()).toEqual({ ours: 'repo-not-ready', unowned: 'repo-not-ready' });

      await h.registerRepo(R, { orgId: 'org-1', status: 'ready' });
      await enqueue('theirs', R, 'org-2');
      expect(await holds()).toEqual({ theirs: 'repo-not-ready' });
      expect((await h.link.claim(w1(), [R]))?.job.title).toBe('ours');
      expect((await h.link.claim(w2(), [R]))?.job.title).toBe('unowned');
      await h.link.finish((await h.queue.list()).find((j) => j.title === 'ours')!.id, w1(), 'done');
      expect(await h.link.claim(w1(), [R])).toBeNull();
    });

    it('lets a worker for any repo take registered, ready repos and nothing else', async () => {
      const [ready, removed, unknown] = [`${R}-ready`, `${R}-removed`, `${R}-unknown`];
      await h.registerRepo(ready, { orgId: 'org-1', status: 'ready' });
      await h.registerRepo(removed, { orgId: 'org-1', status: 'removed' });
      for (const repo of [unknown, removed, ready]) await h.queue.enqueue(commission(['src'], repo), repo);
      expect(await holds()).toEqual({ [ready]: 'no-worker', [removed]: 'repo-not-ready', [unknown]: 'no-worker' });

      const any = `any-${R}`;
      await h.link.register({ id: any, repos: [ANY_REPO], host: 'h' });
      expect(await holds()).toEqual({ [removed]: 'repo-not-ready', [unknown]: 'no-worker' });
      const claimed = await h.link.claim(any, [ANY_REPO]);
      expect(claimed?.job.repo).toBe(ready);
      expect(await h.link.claim(any, [ANY_REPO])).toBeNull();

      at(t + JOB_LEASE_MS + 1);
      expect(await h.link.claim(any, [ANY_REPO])).toMatchObject({ job: { repo: ready, attempts: 2 } });
    });

    it('says which queued jobs wait for scope, and says nothing about ones a free worker could take', async () => {
      const titles = ['running', 'blocked', 'free'];
      for (const [i, scope] of ['src/a', 'src/a/deep', 'src/b'].entries()) {
        at(t + 1);
        await h.queue.enqueue(commission([scope], titles[i]!), R);
      }
      await h.link.claim(w1(), [R]);
      expect(await holds()).toEqual({ blocked: 'scope-busy' });
    });

    it.each<JobKind>(['improvement', 'maintenance'])('holds %s work while product work is queued or running, not while it is parked', async (kind) => {
      await h.link.setEnvelope(R, { limitUsd: 10, periodMs: null });
      await h.queue.enqueue(commission(['src/upkeep'], 'upkeep'), R, { kind });
      at(t + 1);
      const product = commission(['src/product'], 'product');
      await h.queue.enqueue(product, R);

      expect(await holds()).toEqual({ upkeep: 'waiting-on-product' });
      expect((await h.link.claim(w1(), [R]))?.job.id).toBe(product.id);
      expect(await h.link.claim(w2(), [R])).toBeNull();
      expect(await holds()).toEqual({ upkeep: 'waiting-on-product' });

      await h.link.park(product.id, w1(), { question: 'q?', options: [], deadline: t + 10_000 });
      expect(await holds()).toEqual({});
      expect((await h.link.claim(w2(), [R]))?.job.title).toBe('upkeep');
    });

    it('forgets a deregistered worker', async () => {
      await h.link.deregister(w2());
      expect((await h.queue.workers()).map((w) => w.id)).not.toContain(w2());
    });
  });
}
