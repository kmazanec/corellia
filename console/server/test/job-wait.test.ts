/** Why a queued job has not started, from the claim rules to the job's view. */

import { afterEach, describe, expect, it } from 'vitest';

import { MemoryEventSource } from '../src/events/event-source.js';
import { ensureControlPlaneSchema, ensureJobSchema, MemoryJobQueue, PgWorkerLink, type CommissionInput } from '../src/factory.js';
import { PgJobQueue } from '../src/jobs/pg-job-queue.js';
import { ReadModel } from '../src/read-model/read-model.js';
import { DB_URL } from './console-harness.js';
import { isolatedPool } from './pg-schema.js';

const REPO = 'acme/widgets';
const job = (id: string, scope: string[]): CommissionInput => ({ id, title: id, spec: { description: 'x' }, scope, budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 } });

describe('why a job is waiting', () => {
  const setup = async () => {
    const queue = new MemoryJobQueue();
    const model = new ReadModel(new MemoryEventSource(), queue);
    const waiting = async (id: string) => {
      await model.sync();
      return model.job(id)!.queue!.waiting;
    };
    return { queue, model, waiting };
  };

  it('says a worker is missing, then that the job is only waiting its turn', async () => {
    const { queue, waiting } = await setup();
    await queue.enqueue(job('a', ['src/a']), REPO);
    expect(await waiting('a')).toMatchObject({ reason: 'no-worker', explanation: `No running worker serves ${REPO}.`, remedy: expect.stringContaining('operator') });
    await queue.register({ id: 'w1', repos: [REPO], host: 'h' });
    expect(await waiting('a')).toMatchObject({ reason: 'next-free-worker', remedy: expect.stringContaining('Nobody needs to act') });
  });

  it('never names the job it is waiting on, which the reader may not be allowed to see', async () => {
    const { queue, waiting } = await setup();
    await queue.register({ id: 'w1', repos: [REPO], host: 'h' });
    await queue.enqueue(job('someone-elses', ['src/shared']), REPO);
    await queue.claim('w1', [REPO]);
    await queue.enqueue(job('mine', ['src/shared/x']), REPO);
    await queue.enqueue(job('upkeep', ['docs']), REPO, { kind: 'maintenance' });
    await queue.enqueue(job('improve', ['src/z']), 'factory/repo', { kind: 'improvement' });
    await queue.register({ id: 'w2', repos: ['factory/repo'], host: 'h' });
    const waits = { mine: await waiting('mine'), upkeep: await waiting('upkeep'), improve: await waiting('improve') };
    expect(waits).toMatchObject({ mine: { reason: 'scope-busy' }, upkeep: { reason: 'waiting-on-product' }, improve: { reason: 'envelope-empty' } });
    expect(JSON.stringify(waits)).not.toContain('someone-elses');
  });

  it('says a spend cap holds the job, without the figures a member may not see', async () => {
    const { queue, waiting } = await setup();
    await queue.register({ id: 'w1', repos: [REPO], host: 'h' });
    queue.registerRepo(REPO, { orgId: '1', status: 'ready' });
    queue.setSpendCap('1', 'org', 0);
    await queue.enqueue(job('a', ['src/a']), REPO, { orgId: '1' });
    const wait = await waiting('a');
    expect(wait).toMatchObject({ reason: 'spend-cap', explanation: expect.stringContaining('spend cap') });
    expect(JSON.stringify(wait)).not.toContain('$');
  });

  it('names who can enable a repo that is not ready', async () => {
    const { queue, waiting } = await setup();
    queue.registerRepo(REPO, { orgId: '1', status: 'disabled' });
    await queue.enqueue(job('a', ['src/a']), REPO, { orgId: '1' });
    expect(await waiting('a')).toMatchObject({ reason: 'repo-not-ready', remedy: expect.stringContaining('admin of the repo') });
  });

  it('is null once the job has started, and points an answered job at the worker holding its files', async () => {
    const { queue, waiting } = await setup();
    await queue.register({ id: 'w1', repos: [REPO], host: 'h' });
    await queue.enqueue(job('a', ['src/a']), REPO);
    await queue.claim('w1', [REPO]);
    expect(await waiting('a')).toBeNull();
    await queue.park('a', 'w1', { question: 'q', options: [], deadline: 9e15 });
    expect(await waiting('a')).toBeNull();
    await queue.answer('a', 'yes');
    expect((await waiting('a'))!.explanation).toContain('Waiting for w1');
  });

  it('tells subscribers when only the reason changed', async () => {
    const { queue, model } = await setup();
    await queue.enqueue(job('a', ['src/a']), REPO);
    await model.sync();
    const changed: string[] = [];
    model.subscribeJobs((id) => changed.push(id));
    await model.sync();
    expect(changed).toEqual([]);
    await queue.register({ id: 'w1', repos: [REPO], host: 'h' });
    await model.sync();
    expect(changed).toEqual(['a']);
  });
});

describe.skipIf(!DB_URL)('why a job is waiting, on Postgres', () => {
  let drop = async () => {};
  afterEach(() => drop());

  it('asks the same claim rules the workers use', async () => {
    const { pool, drop: d } = await isolatedPool(DB_URL!, 'wait');
    drop = d;
    await ensureJobSchema(pool);
    await ensureControlPlaneSchema(pool);
    const queue = new PgJobQueue(pool);
    await queue.enqueue(job('a', ['src/a']), REPO);
    expect(await queue.holds()).toMatchObject([{ jobId: 'a', reason: 'no-worker' }]);
    await new PgWorkerLink(pool).register({ id: 'w1', repos: [REPO], host: 'h' });
    expect(await queue.holds()).toEqual([]);
  });
});
