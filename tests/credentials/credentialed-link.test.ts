import { describe, expect, it } from 'vitest';

import type { CredentialProvider, JobCredentials } from '../../src/contract/credentials.js';
import type { JobRecord } from '../../src/contract/jobs.js';
import { CredentialedLink } from '../../src/credentials/credentialed-link.js';
import { GitHubApiError } from '../../src/credentials/github-app.js';
import { CredentialRefusal } from '../../src/credentials/refusal.js';
import { DEFERRAL_DELAYS_MS } from '../../src/substrate/deferral.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';

const REPO = 'acme/widgets';
const CREDENTIALS: JobCredentials = {
  git: { token: 'ghs_secret', expiresAt: 1 },
  model: { source: 'org', keyId: 'k1', env: { OPENROUTER_API_KEY: 'sk-or-secret' } },
};

async function setup(forJob: (job: JobRecord) => Promise<JobCredentials>, now?: () => number) {
  const queue = new MemoryJobQueue(now ? { now } : {});
  const recorded: unknown[][] = [];
  const provider: CredentialProvider = { forJob, gitFor: async () => null };
  const link = new CredentialedLink({
    link: queue,
    provider,
    recordKeySource: async (...args) => {
      recorded.push(args);
    },
  });
  await link.register({ id: 'w1', repos: [REPO], host: 'test' });
  const enqueue = (id: string) =>
    queue.enqueue(
      { id, title: id, spec: {}, scope: [`src/${id}`], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 } },
      REPO,
    );
  return { queue, link, recorded, enqueue };
}

describe('CredentialedLink', () => {
  it('delivers credentials with the claim and records only where the model key came from and its id', async () => {
    const { queue, link, recorded, enqueue } = await setup(async () => CREDENTIALS);
    await enqueue('a');
    const claimed = await link.claim('w1', [REPO]);
    expect(claimed?.credentials).toBe(CREDENTIALS);
    expect(claimed?.job).toMatchObject({ keySource: 'org', keyId: 'k1' });
    expect(recorded).toEqual([['a', 'w1', 'org', 'k1']]);
    expect(JSON.stringify([claimed?.job, await queue.get('a')])).not.toMatch(/secret/);
  });

  it('records who pays when the org is billed for the house key', async () => {
    const billed = { customerId: 'cus_acme', markupBps: 2_000 };
    const { link, recorded, enqueue } = await setup(async () => ({ git: null, model: { source: 'house', keyId: null, env: {}, billed } }));
    await enqueue('a');
    await link.claim('w1', [REPO]);
    expect(recorded).toEqual([['a', 'w1', 'house', null, billed]]);
  });

  it('blocks a job that may not run, with the reason, and claims the next', async () => {
    const { queue, link, enqueue } = await setup(async (job) => {
      if (job.id === 'a') throw new CredentialRefusal('acme has no model API key');
      return CREDENTIALS;
    });
    await enqueue('a');
    await enqueue('b');
    expect((await link.claim('w1', [REPO]))?.job.id).toBe('b');
    expect(await queue.get('a')).toMatchObject({ state: 'blocked', detail: 'acme has no model API key', leaseUntil: null });
  });

  it.each([
    ['blocks the job on a failure that will not pass', 'E_SURPRISE', 'blocked'],
    ['puts the job back for later on an outage', 'ECONNREFUSED', 'queued'],
  ])('%s, naming it by its code and never by its text, which may quote a secret', async (_name, code, state) => {
    const { queue, link, enqueue } = await setup(async () => {
      throw Object.assign(new Error('connect to postgres://u:hunter2@db failed'), { code });
    });
    await enqueue('a');
    expect(await link.claim('w1', [REPO])).toBeNull();
    const job = await queue.get('a');
    expect(job).toMatchObject({ state, detail: expect.stringContaining(code) as string });
    expect(job?.detail).not.toContain('hunter2');
  });

  it('claims the next job past one put off, and tries that one again once its pause is over', async () => {
    let down = true;
    let now = 1_000;
    const { queue, link, enqueue } = await setup(
      async (job) => {
        if (job.id === 'a' && down) throw new GitHubApiError(503, 'mint token for acme/widgets', 'no message');
        return CREDENTIALS;
      },
      () => now,
    );
    await enqueue('a');
    await enqueue('b');
    expect((await link.claim('w1', [REPO]))?.job.id).toBe('b');
    await link.finish('b', 'w1', 'done');
    down = false;
    expect(await link.claim('w1', [REPO])).toBeNull();
    now += DEFERRAL_DELAYS_MS[0]!;
    expect((await link.claim('w1', [REPO]))?.job).toMatchObject({ id: 'a', attempts: 1, detail: null });
  });

  it('keeps a refusal the queue did not take, and records it before claiming anything else', async () => {
    const { queue, link, enqueue } = await setup(async () => {
      throw new CredentialRefusal('no key');
    });
    await enqueue('a');
    const finish = queue.finish.bind(queue);
    queue.finish = async () => {
      throw new Error('database is away');
    };
    await expect(link.claim('w1', [REPO])).rejects.toThrow('database is away');
    expect((await queue.get('a'))?.state).toBe('running');

    queue.finish = finish;
    expect(await link.claim('w1', [REPO])).toBeNull();
    expect(await queue.get('a')).toMatchObject({ state: 'blocked', detail: 'no key' });
  });
});
