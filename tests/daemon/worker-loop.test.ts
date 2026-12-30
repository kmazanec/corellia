import { describe, expect, it, vi } from 'vitest';

import type { CommissionInput } from '../../src/contract/brief.js';
import type { Engine } from '../../src/engine/engine.js';
import { WorkerLoop, type JobRun } from '../../src/daemon/worker-loop.js';
import { JOB_LEASE_MS } from '../../src/contract/jobs.js';
import { buildSimulatedEngine } from '../../src/dev/simulated-engine.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { Listener } from '../../src/listener/listener.js';
import { DEFERRAL_DELAYS_MS } from '../../src/substrate/deferral.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';
import { WorkspaceOutage, WorkspaceRefusal } from '../../src/workspace/failures.js';

const REPO = 'acme/widgets';

function commission(id: string, simulate?: string): CommissionInput {
  return {
    id,
    title: `Job ${id}`,
    spec: simulate ? { description: 'x', simulate } : { description: 'x' },
    scope: [`src/${id}`],
    budget: { attempts: 3, tokens: 1000, toolCalls: 10, wallClockMs: 60_000 },
  };
}

/** A run in a checkout with no trees in it. */
const inPlace = (listener: Listener): JobRun => ({ listener, repoRoot: '/no-checkout', release: async () => {} });

function setup(
  engine?: (store: InMemoryEventStore) => Engine,
  workerSleep: (ms: number) => Promise<void> = async () => {},
  openJob: (run: JobRun) => Promise<JobRun> = async (run) => run,
) {
  let now = 1_000;
  const clock = () => now;
  const queue = new MemoryJobQueue({ now: clock });
  const store = new InMemoryEventStore();
  const listener = new Listener({
    engine: engine ? engine(store) : buildSimulatedEngine({ store, stepMs: 0, now: clock, sleep: async () => {} }),
    store,
    now: clock,
  });
  const lines: string[] = [];
  const worker = new WorkerLoop({
    id: 'w1',
    repos: [REPO],
    host: 'test',
    link: queue,
    openJob: () => openJob(inPlace(listener)),
    store,
    now: clock,
    pollMs: 1,
    heartbeatMs: 5,
    sleep: workerSleep,
    log: (l) => lines.push(l),
  });
  return { queue, store, worker, lines, advance: (ms: number) => (now += ms) };
}

// Each test drives WorkerLoop.tick() by hand; the start/stop loop gets its own test.

describe('WorkerLoop', () => {
  it('claims a queued job and records it done', async () => {
    const { queue, store, worker } = setup();
    await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
    await queue.enqueue(commission('j1'), REPO);

    expect(await worker.tick()).toBe('ran');
    expect(await queue.get('j1')).toMatchObject({ state: 'done', workerId: 'w1', attempts: 1 });
    expect((await store.list({ goalId: 'j1' })).map((e) => e.type)).toContain('emitted');
    expect((await queue.workers())[0]?.currentJobId).toBeNull();
    expect(await worker.tick()).toBe('idle');
  });

  it('hands a park to the queue, and resumes it on the same worker once answered', async () => {
    const { queue, store, worker } = setup();
    await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
    await queue.enqueue(commission('p1', 'parked'), REPO);

    await worker.tick();
    const parked = await queue.get('p1');
    expect(parked).toMatchObject({ state: 'parked', affinityWorkerId: 'w1' });
    expect(parked?.brief?.question).toMatch(/public API/);
    expect(parked?.brief?.options).toEqual(['Keep the API', 'Break it and migrate callers']);
    expect(await worker.tick()).toBe('idle');

    await queue.answer('p1', 'Keep the API');
    expect(await worker.tick()).toBe('ran');
    expect(await queue.get('p1')).toMatchObject({ state: 'done', attempts: 2 });
    const resumed = (await store.list({ goalId: 'p1', type: 'resumed' }))[0];
    expect(resumed).toMatchObject({ answer: 'Keep the API' });
  });

  it('records blockers as a failed job', async () => {
    const { queue, worker } = setup();
    await queue.enqueue(commission('f1', 'failed'), REPO);
    await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
    await worker.tick();
    expect(await queue.get('f1')).toMatchObject({ state: 'failed', detail: 'module 3 blocked' });
  });

  it('records a run that throws as failed with its message', async () => {
    const { queue, worker } = setup(() => ({ run: () => Promise.reject(new Error('provider exploded')) }) as unknown as Engine);
    await queue.enqueue(commission('e1'), REPO);
    await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
    await worker.tick();
    expect(await queue.get('e1')).toMatchObject({ state: 'failed', detail: 'provider exploded' });
  });

  it('bounces a park nobody answered, and logs the bounce', async () => {
    const { queue, store, worker, advance } = setup();
    await queue.enqueue(commission('b1', 'parked'), REPO);
    await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
    await worker.tick();
    const deadline = (await queue.get('b1'))!.brief!.deadline;
    advance(deadline);
    await worker.tick();
    expect(await queue.get('b1')).toMatchObject({ state: 'blocked' });
    const bounce = (await store.list({ goalId: 'b1', type: 'blocked' })).at(-1);
    expect(bounce).toMatchObject({ resolution: 'bounce' });
  });

  it('marks the job in hand interrupted when the worker leaves', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const { queue, worker } = setup(
      () =>
        ({
          run: async () => {
            await hold;
            return { artifact: null, proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: [], learned: '' };
          },
        }) as unknown as Engine,
    );
    await queue.enqueue(commission('i1'), REPO);
    await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
    const running = worker.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(worker.current?.id).toBe('i1');

    await worker.leave('worker shut down; worktree preserved');
    expect(await queue.get('i1')).toMatchObject({ state: 'interrupted', detail: 'worker shut down; worktree preserved' });
    expect(await queue.workers()).toEqual([]);
    release();
    await running;
    expect((await queue.get('i1'))?.state).toBe('interrupted');
  });

  it.each<[string, (run: JobRun) => Promise<JobRun>]>([
    ['finished', async (run) => run],
    ['could not be made ready', () => Promise.reject(new WorkspaceOutage('GitHub is down'))],
  ])('leaves a job that was given to another worker alone, though its own run %s', async (_name, open) => {
    let lose = async (): Promise<void> => {};
    const { queue, worker, lines, advance } = setup(undefined, undefined, async (run) => {
      await lose();
      return open(run);
    });
    for (const id of ['w1', 'w2']) await queue.register({ id, repos: [REPO], host: 'test' });
    await queue.enqueue(commission('l1'), REPO);
    lose = async () => {
      advance(JOB_LEASE_MS + 1);
      await queue.claim('w2', [REPO]);
      const heartbeat = vi.spyOn(queue, 'heartbeat');
      await vi.waitFor(() => expect(heartbeat.mock.settledResults).toContainEqual({ type: 'fulfilled', value: false }));
    };
    const taken = { state: 'running', workerId: 'w2', attempts: 2, detail: null };

    await worker.tick();
    expect(await queue.get('l1')).toMatchObject(taken);
    expect((await queue.workers())[0]).toMatchObject({ id: 'w1', currentJobId: null });
    expect(lines.at(-1)).toMatch(/^l1 stopped: this worker lost l1/);
    expect(await worker.tick()).toBe('idle');
    expect(await queue.get('l1')).toMatchObject(taken);
  });

  it.each<[string, 'finish' | 'defer', () => Promise<JobRun> | null, Record<string, unknown>]>([
    ['a finished job stays finished', 'finish', () => null, { state: 'done', detail: null }],
    ['a job put off is put off', 'defer', () => Promise.reject(new WorkspaceOutage('GitHub is down')), { state: 'queued', detail: 'GitHub is down' }],
  ])('when the queue itself is down as a job ends, %s once it is back', async (_name, call, open, expected) => {
    const { queue, worker, advance } = setup(undefined, undefined, (run) => open() ?? Promise.resolve(run));
    await queue.enqueue(commission('q1'), REPO);
    await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
    const down = vi.spyOn(queue, call).mockRejectedValue(new Error('Connection terminated'));
    await expect(worker.tick()).rejects.toThrow('Connection terminated');
    await expect(worker.tick()).rejects.toThrow('Connection terminated');
    expect((await queue.get('q1'))?.state).toBe('running');
    advance(JOB_LEASE_MS + 1); // late, but nobody else has claimed it

    down.mockRestore();
    expect(await worker.tick()).toBe('idle');
    expect(await queue.get('q1')).toMatchObject(expected);
  });

  describe('making a job ready', () => {
    const down = () => Promise.reject(new WorkspaceOutage('could not fetch acme/widgets from GitHub: no route'));

    it('hands the job back for a later try when something it needs is down', async () => {
      const { queue, store, worker, advance } = setup(undefined, undefined, down);
      await queue.enqueue(commission('d1'), REPO);
      await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
      await worker.tick();
      expect(await queue.get('d1')).toMatchObject({ state: 'queued', detail: 'could not fetch acme/widgets from GitHub: no route' });
      expect(await store.list()).toEqual([]);
      expect(worker.current).toBeNull();

      for (const delay of DEFERRAL_DELAYS_MS) {
        expect(await worker.tick()).toBe('idle');
        advance(delay);
        await worker.tick();
      }
      expect(await queue.get('d1')).toMatchObject({ state: 'blocked' });
      expect(await store.list({ type: 'blocked' })).toMatchObject([{ goalId: 'd1', resolution: 'bounce' }]);
    });

    it('blocks the job at once when a person has to act', async () => {
      const { queue, worker } = setup(undefined, undefined, () => Promise.reject(new WorkspaceRefusal('acme/widgets has no branch trunk')));
      await queue.enqueue(commission('r1'), REPO);
      await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
      await worker.tick();
      expect(await queue.get('r1')).toMatchObject({ state: 'blocked', detail: 'acme/widgets has no branch trunk' });
    });

    it('gives the job back whole when the worker leaves before it has started', async () => {
      const { queue, worker } = setup(undefined, undefined, () => new Promise(() => {}));
      await queue.enqueue(commission('n1'), REPO);
      await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
      void worker.tick();
      await new Promise((r) => setTimeout(r, 0));
      expect(worker.current?.id).toBe('n1');
      expect(worker.repoRoot).toBeNull();
      await worker.leave('worker shut down; worktree preserved');
      expect(await queue.get('n1')).toMatchObject({ state: 'queued', attempts: 0 });
    });
  });

  it('tells a run resumed away from its holder, and the log, what is out of reach', async () => {
    const { queue, store, worker, lines } = setup();
    await queue.register({ id: 'gone', repos: [REPO], host: 'test' });
    await queue.enqueue(commission('p1'), REPO);
    await queue.claim('gone', [REPO]);
    await queue.park('p1', 'gone', { question: 'Which API?', options: [], deadline: 1e12 });
    await queue.answer('p1', 'the new one');
    await queue.deregister('gone');

    await queue.register({ id: 'w1', repos: [REPO], host: 'test' });
    await worker.tick();
    expect((await queue.get('p1'))?.state).toBe('done');
    const received = (await store.list({ goalId: 'p1', type: 'goal-received' }))[0];
    expect(JSON.stringify(received)).toMatch(/Which API\?.*are on worker gone, which is gone.*Answer: the new one/);
    expect(lines.join('\n')).toContain('This run starts again from the default branch with the answer');
  });

  it('asks which repos to serve before every claim, and registers again when they change', async () => {
    const queue = new MemoryJobQueue();
    const store = new InMemoryEventStore();
    let repos: string[] = [];
    const listener = new Listener({ engine: buildSimulatedEngine({ store, stepMs: 0, sleep: async () => {} }), store });
    const worker = new WorkerLoop({
      id: 'w1',
      repos: async () => repos,
      host: 'test',
      link: queue,
      openJob: async () => inPlace(listener),
      store,
      pollMs: 1,
      log: () => {},
    });
    await queue.enqueue(commission('q1'), REPO);
    await worker.start();
    await new Promise((r) => setTimeout(r, 10));
    expect((await queue.get('q1'))?.state).toBe('queued');
    repos = [REPO];
    await vi.waitFor(async () => expect((await queue.get('q1'))?.state).toBe('done'));
    expect((await queue.workers())[0]?.repos).toEqual([REPO]);
    await worker.stop();
  });

  it('runs the loop until stopped', async () => {
    const { queue, worker, lines } = setup(undefined, (ms) => new Promise((r) => setTimeout(r, ms)));
    await queue.enqueue(commission('l1'), REPO);
    await worker.start();
    for (let i = 0; i < 50 && (await queue.get('l1'))?.state !== 'done'; i++) await new Promise((r) => setTimeout(r, 1));
    await worker.stop();
    expect((await queue.get('l1'))?.state).toBe('done');
    expect(lines[0]).toBe(`registered for ${REPO}`);
  });
});
