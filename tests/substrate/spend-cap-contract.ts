/**
 * How every job queue keeps an org inside its spend caps (ADR-063): what is
 * left bounds each job, money held by running jobs is not handed out twice, and
 * every dollar counts once, in the month it was settled.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { JOB_LEASE_MS, type JobHold, type JobRecord } from '../../src/contract/jobs.js';
import { commission, type QueueHarness } from './job-queue-contract.js';

const HOUR = 3_600_000;

export function describeSpendCapContract(name: string, make: () => Promise<QueueHarness>, opts: { skip?: boolean } = {}): void {
  describe.skipIf(opts.skip ?? false)(`spend cap contract: ${name}`, () => {
    const ORG = 'org-1';
    const REPOS = ['acme/api', 'acme/web'];
    const workers = ['w1', 'w2', 'w3', 'w4'];
    let h: QueueHarness;
    let t: number;
    const at = (ms: number) => {
      t = ms;
      h.setNow(ms);
    };

    beforeEach(async () => {
      h = await make();
      at(Date.UTC(2026, 10, 10));
      for (const repo of [...REPOS, 'other/app']) await h.registerRepo(repo, { orgId: repo === 'other/app' ? 'org-2' : ORG, status: 'ready' });
      for (const id of workers) await h.link.register({ id, repos: [...REPOS, 'other/app'], host: 'h' });
    });
    afterEach(async () => {
      await h.close();
    });

    const enqueue = async (over: { repo?: string; ceilingUsd?: number; orgId?: string; by?: { id: string; login: string } } = {}): Promise<string> => {
      const input = { ...commission([]), ...(over.ceilingUsd === undefined ? {} : { spendCeilingUsd: over.ceilingUsd }) };
      input.scope = [`src/${input.id}`];
      at(t + 1);
      await h.queue.enqueue(input, over.repo ?? REPOS[0]!, { orgId: over.orgId ?? ORG, commissionedBy: over.by?.login ?? 'octocat', commissionedById: over.by?.id ?? '7' });
      return input.id;
    };
    const claim = async (id = 'w1', repos = REPOS): Promise<JobRecord | null> => (await h.link.claim(id, repos))?.job ?? null;
    /** Every worker asks at once; the jobs they got. */
    const race = async (): Promise<JobRecord[]> => (await Promise.all(workers.map((id) => claim(id)))).filter((job) => job !== null);
    const holdOn = async (jobId: string): Promise<JobHold | undefined> => (await h.link.holds()).find((x) => x.jobId === jobId);

    it('gives a job what the cap leaves, then holds the next one and says why', async () => {
      await h.setSpendCap(ORG, 'org', 10);
      const first = await enqueue();
      const second = await enqueue();
      expect(await claim()).toMatchObject({ id: first, input: { spendCeilingUsd: 10 } });
      await h.spend(first, 9);
      await h.link.finish(first, 'w1', 'failed', 'blocked');

      expect(await claim()).toMatchObject({ id: second, input: { spendCeilingUsd: 1 } });
      await h.spend(second, 1);
      await h.link.finish(second, 'w1', 'done');
      const third = await enqueue();
      expect(await claim()).toBeNull();
      expect(await holdOn(third)).toMatchObject({ reason: 'spend-cap', detail: expect.stringMatching(/spend cap cannot fund this job: \$10\.00 of \$10\.00 spent this month\. An admin/) as string });

      await h.setSpendCap(ORG, 'org', null);
      expect(await claim()).toMatchObject({ id: third });
    });

    it('starts a job only when its whole ceiling is there, and resumes it on what is left', async () => {
      await h.setSpendCap(ORG, 'org', 5);
      const job = await enqueue({ ceilingUsd: 6 });
      expect(await claim()).toBeNull();
      expect((await holdOn(job))?.detail).toMatch(/the job may cost up to \$6\.00/);

      await h.setSpendCap(ORG, 'org', 7);
      expect(await claim()).toMatchObject({ id: job, input: { spendCeilingUsd: 6 } });
      await h.spend(job, 4);
      await h.link.park(job, 'w1', { question: 'q?', options: [], deadline: t + HOUR });
      await h.queue.answer(job, 'a');
      await h.setSpendCap(ORG, 'org', 5);
      expect(await claim()).toMatchObject({ id: job, input: { spendCeilingUsd: 1 } });
      expect((await h.queue.get(job))?.input.spendCeilingUsd).toBe(6);
    });

    it('never promises the same dollars to two workers, on whichever repos they run', async () => {
      await h.setSpendCap(ORG, 'org', 10);
      for (let i = 0; i < 6; i++) await enqueue({ repo: REPOS[i % 2]!, ceilingUsd: 4 });
      const running = await race();
      expect(running).toHaveLength(2);
      const waiting = (await h.link.holds()).filter((x) => x.reason === 'spend-cap');
      expect(waiting).toHaveLength(4);
      expect(waiting[0]!.detail).toMatch(/\$0\.00 of \$10\.00 spent this month and \$8\.00 held by running jobs, and the job may cost up to \$4\.00/);

      // A finish racing the claims frees what the job did not spend, and only that.
      await h.spend(running[0]!.id, 2);
      await h.link.finish(running[0]!.id, running[0]!.workerId!, 'done');
      expect(await race()).toHaveLength(1);
      expect(await race()).toHaveLength(0);
    });

    it('counts every dollar once, however often the job stops', async () => {
      await h.setSpendCap(ORG, 'org', 10);
      const job = await enqueue();
      await claim();
      await h.spend(job, 1);
      await h.link.park(job, 'w1', { question: 'q?', options: [], deadline: t + HOUR });
      await h.queue.answer(job, 'a');
      expect(await claim()).toMatchObject({ input: { spendCeilingUsd: 9 } });

      await h.spend(job, 2);
      at(t + JOB_LEASE_MS + 1);
      expect(await claim('w2')).toMatchObject({ id: job, attempts: 3, input: { spendCeilingUsd: 7 } });
      await h.spend(job, 3);
      await h.link.finish(job, 'w2', 'interrupted');
      await enqueue();
      expect(await claim()).toMatchObject({ input: { spendCeilingUsd: 4 } });
    });

    it('takes back what a lost worker held on a repo no one else serves', async () => {
      await h.setSpendCap(ORG, 'org', 10);
      const lost = await enqueue({ repo: REPOS[1]! });
      await claim('w2', [REPOS[1]!]);
      const waiting = await enqueue();
      expect(await claim('w1', [REPOS[0]!])).toBeNull();
      at(t + JOB_LEASE_MS + 1);
      expect(await claim('w1', [REPOS[0]!])).toMatchObject({ id: waiting, input: { spendCeilingUsd: 10 } });
      expect(await h.queue.get(lost)).toMatchObject({ state: 'queued' });
    });

    it('caps one user apart from the rest of the org, whatever name they go by', async () => {
      await h.setSpendCap(ORG, 'org', 10);
      await h.setSpendCap(ORG, { userId: '7' }, 4);
      const before = await enqueue({ by: { id: '7', login: 'octocat' }, ceilingUsd: 2 });
      await claim();
      await h.spend(before, 2);
      await h.link.finish(before, 'w1', 'done');

      const renamed = await enqueue({ by: { id: '7', login: 'mona' }, ceilingUsd: 3 });
      const namesake = await enqueue({ by: { id: '8', login: 'octocat' }, ceilingUsd: 3 });
      expect(await claim()).toMatchObject({ id: namesake });
      expect(await holdOn(renamed)).toMatchObject({ reason: 'spend-cap', detail: expect.stringMatching(/mona's spend cap in .* \$2\.00 of \$4\.00 spent/) as string });
      await h.setSpendCap(ORG, { userId: '7' }, null);
      expect(await claim('w2')).toMatchObject({ id: renamed });
    });

    it("bounds what an org spends on the operator's key, and says who can raise it", async () => {
      await h.setSpendCap(ORG, 'house', 3);
      const job = await enqueue({ ceilingUsd: 4 });
      expect(await claim()).toBeNull();
      expect((await holdOn(job))?.detail).toMatch(/^The limit on what .* spends on the factory's model key cannot fund this job.*A factory admin can raise it\.$/);
    });

    it('starts over with the calendar month, and binds no other org', async () => {
      await h.setSpendCap(ORG, 'org', 5);
      const job = await enqueue();
      await claim();
      await h.spend(job, 5);
      await h.link.finish(job, 'w1', 'done');
      const next = await enqueue();
      const elsewhere = await enqueue({ repo: 'other/app', orgId: 'org-2', ceilingUsd: 50 });
      expect(await claim('w1', [...REPOS, 'other/app'])).toMatchObject({ id: elsewhere, input: { spendCeilingUsd: 50 } });

      at(Date.UTC(2026, 11, 1) - 1);
      expect(await claim('w2')).toBeNull();
      at(Date.UTC(2026, 11, 1));
      expect(await claim('w2')).toMatchObject({ id: next, input: { spendCeilingUsd: 5 } });
    });
  });
}
