/**
 * A question only a person can answer, from the goal that asks it to the answer
 * and back into the tree. Real listener, engine and gates; scripted brain.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { Script } from '../../src/brains/scripted.js';
import { PERSON_ANSWER_MS, type Decision } from '../../src/contract/decision.js';
import { WorkerLoop } from '../../src/daemon/worker-loop.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';
import {
  buildScript,
  childPlan,
  commissionFor,
  fixtureRepo,
  freezeCriteria,
  frontDoor,
  git,
  PASS,
  splitInto,
  writeFiles,
} from '../helpers/commission-tree.js';

const TOKEN = { 'src/auth/token.js': 'export const token = () => "t";\n' };
const CART = { 'src/cart.js': 'export const cart = () => [];\n' };
const TABLE = { 'src/migrations/orders.js': 'export const up = () => {};\n' };
const ENVELOPE = { budget: commissionFor().budget, spendCeilingUsd: 10 };
const CRITERIA = { token: { file: 'src/auth/token.js' } } as const;
const authWork = () => commissionFor({ id: 'login', title: 'Issue a token', scope: ['src/auth/'] });
const buildsToken = (): Script => buildScript(CRITERIA, [TOKEN], ['src/auth/']);

let remove: () => void = () => {};
afterEach(() => remove());

function emptyRepo(): string {
  const fixture = fixtureRepo({ 'src/index.js': 'export {};\n' });
  remove = fixture.remove;
  return fixture.repo;
}

/** One round of `builds`, each a builder that owns its scope, scripted for `runs` runs from the top. */
function oneRound(
  checks: Parameters<typeof freezeCriteria>[0],
  builds: Record<string, { scope: string[]; files: Record<string, string> }>,
  runs: number,
): Script {
  const again = <T>(steps: T[]): T[] => Array.from({ length: runs }, () => steps).flat();
  const children = Object.entries(builds).map(([name, build]) =>
    childPlan(name, 'implement', { scope: build.scope, dependsOn: ['criteria'] }),
  );
  return {
    decide: { 'deliver-intent': [splitInto(childPlan('criteria', 'author-acceptance-criteria'), ...children)] },
    judge: { 'deliver-intent': [PASS], implement: [PASS] },
    step: {
      criteria: again(freezeCriteria(checks)),
      ...Object.fromEntries(Object.entries(builds).map(([name, build]) => [name, again(writeFiles(build.files))])),
    },
  };
}

describe('a commission that touches a sensitive path', () => {
  it('waits for a person before anything is spent, and goes on once they grant it', async () => {
    const repo = emptyRepo();
    const door = frontDoor(repo, buildsToken());
    const waiting = await door.listener.commission(authWork());

    expect(waiting.blockers.join('\n')).toMatch(/waiting/i);
    expect(door.listener.status().parked).toMatchObject([
      { id: 'login', question: expect.stringContaining('src/auth/') },
    ]);
    expect(await door.eventsOf('decided')).toEqual([]);
    expect(await door.eventsOf('gate-decision')).toEqual([]);
    const [parked] = await door.eventsOf('parked');
    expect(parked).toMatchObject({ goalId: 'login', ttlMs: PERSON_ANSWER_MS, brief: { options: ['grant', 'deny'] } });

    const report = await door.listener.answer('login', 'grant', 'sam');
    expect(report.blockers).toEqual([]);
    expect(await door.eventsOf('resumed')).toMatchObject([{ goalId: 'login', answer: 'grant', by: 'sam' }]);
    const gates = await door.eventsOf('gate-decision');
    expect(new Set(gates.map((gate) => gate.goalId))).toEqual(new Set(['login', 'login/criteria', 'login/build-0']));
    expect(gates.every((gate) => gate.resolution === 'granted')).toBe(true);
    const branch = (await door.eventsOf('worktree-collected'))[0]!.branch;
    expect(git(repo, 'show', `${branch}:src/auth/token.js`)).toContain('token');
    expect(door.listener.status()).toMatchObject({ parked: [], running: [] });
  });

  it('is denied at the deadline when nobody answers, and not a moment before', async () => {
    let now = 1_000;
    const door = frontDoor(emptyRepo(), buildsToken(), { now: () => now });
    await door.listener.commission(authWork());

    now += PERSON_ANSWER_MS - 1;
    await door.listener.tick();
    expect(door.listener.status().parked).toHaveLength(1);

    now += 1;
    await door.listener.tick();
    expect(door.listener.status().parked).toEqual([]);
    expect(await door.eventsOf('gate-decision')).toMatchObject([{ goalId: 'login', resolution: 'denied' }]);
    expect((await door.eventsOf('blocked')).map((event) => event.resolution)).toEqual(['park', 'deny']);
    await expect(door.listener.answer('login', 'grant')).rejects.toThrow(/no parked intent/i);
    expect(await door.eventsOf('decided')).toEqual([]);
  });

  it('ends without another run when a person refuses, and mints no work to improve on it', async () => {
    const door = frontDoor(emptyRepo(), buildsToken(), { listener: { standingEnvelope: ENVELOPE } });
    await door.listener.commission(authWork());

    const report = await door.listener.answer('login', 'No, leave sign-in alone.', 'sam');
    expect(report.blockers).toEqual([expect.stringMatching(/refused.*leave sign-in alone.*src\/auth\//i)]);
    expect(await door.eventsOf('gate-decision')).toMatchObject([{ goalId: 'login', resolution: 'denied' }]);
    expect(await door.eventsOf('goal-received')).toHaveLength(1);
    expect(await door.eventsOf('decided')).toEqual([]);
    expect(door.listener.status()).toMatchObject({ parked: [], running: [], queued: [], parkedImprovement: [] });
  });

  it('takes one answer only, and none once the deadline has begun to close it', async () => {
    let now = 1_000;
    const door = frontDoor(emptyRepo(), buildsToken(), { now: () => now });
    await door.listener.commission(authWork());
    const first = door.listener.answer('login', 'deny');
    await expect(door.listener.answer('login', 'grant')).rejects.toThrow(/no parked intent/i);
    await first;

    await door.listener.commission(authWork());
    now += PERSON_ANSWER_MS;
    const closing = door.listener.tick();
    await expect(door.listener.answer('login', 'grant')).rejects.toThrow(/no parked intent/i);
    expect(await closing).toEqual({ bounced: [], denied: ['login'] });
  });

  it('asks again when the same id is commissioned afresh', async () => {
    const door = frontDoor(emptyRepo(), buildScript(CRITERIA, [TOKEN, TOKEN], ['src/auth/']));
    await door.listener.commission(authWork());
    expect((await door.listener.answer('login', 'grant')).blockers).toEqual([]);

    await door.listener.commission(authWork());
    expect(door.listener.status().parked).toMatchObject([{ id: 'login' }]);
  });
});

describe('a question raised below the root', () => {
  const split = (runs: number): Script =>
    oneRound(
      { cart: { file: 'src/cart.js' }, token: { file: 'src/auth/token.js' }, table: { file: 'src/migrations/orders.js' } },
      {
        cart: { scope: ['src/cart.js'], files: CART },
        token: { scope: ['src/auth/'], files: TOKEN },
        table: { scope: ['src/migrations/'], files: TABLE },
      },
      runs,
    );

  it('parks the whole commission, and each grant opens only what it was asked for', async () => {
    const door = frontDoor(emptyRepo(), split(3));
    const parkedOn = () => door.listener.status().parked.map((park) => park.question).join();

    await door.listener.commission(commissionFor());
    expect(door.listener.status().parked.map((park) => park.id)).toEqual(['shop']);
    const first = parkedOn();
    expect(await door.eventsOf('round-assessed')).toHaveLength(1);

    const second = await door.listener.answer('shop', 'grant');
    expect(second.blockers.join()).toMatch(/waiting for a person/i);
    expect(parkedOn()).not.toBe(first);

    const done = await door.listener.answer('shop', 'Grant, but keep it small');
    expect(done.blockers).toEqual([]);
    const granted = (await door.eventsOf('gate-decision')).map((gate) => `${gate.goalId} ${gate.resolution}`);
    expect(new Set(granted)).toEqual(new Set(['shop/token granted', 'shop/table granted']));
  });

  it('delivers nothing while files behind a gate wait for a grant', async () => {
    const repo = emptyRepo();
    const door = frontDoor(
      repo,
      oneRound({ token: { file: 'src/auth/token.js' } }, { build: { scope: ['src/'], files: TOKEN } }, 2),
    );
    const waiting = await door.listener.commission(commissionFor());
    expect(waiting.blockers[0]).toMatch(/src\/auth\/token\.js/);
    expect(await door.eventsOf('partial-delivered')).toEqual([]);
    expect((await door.eventsOf('round-assessed')).map((round) => round.outcome)).not.toContain('done');
    expect(door.listener.status().parked).toHaveLength(1);

    expect((await door.listener.answer('shop', 'grant')).blockers).toEqual([]);
  });
});

describe("a planner's question", () => {
  const ASK: Decision = {
    kind: 'block',
    brief: {
      question: 'Which currency should a receipt use?',
      options: ['EUR', 'USD'],
      links: ['shop'],
      deadlineMs: PERSON_ANSWER_MS,
      waits: true,
      onTimeout: 'deny',
    },
  };

  it('parks the commission, and its answer is there when the work starts again', async () => {
    const script = oneRound({ cart: { file: 'src/cart.js' } }, { build: { scope: ['src/'], files: CART } }, 1);
    const door = frontDoor(emptyRepo(), {
      ...script,
      decide: { 'deliver-intent': [ASK, ...script.decide!['deliver-intent']!] },
    });
    await door.listener.commission(commissionFor());
    expect(door.listener.status().parked).toMatchObject([{ id: 'shop', question: 'Which currency should a receipt use?' }]);

    expect((await door.listener.answer('shop', 'EUR')).blockers).toEqual([]);
    const restarted = (await door.eventsOf('goal-received')).filter((event) => event.goalId === 'shop').at(-1)!;
    expect(restarted.goal.memories).toMatchObject([
      { id: 'shop:answer', content: 'Question: Which currency should a receipt use?\nAnswer: EUR' },
    ]);
  });
});

describe('a commission that has spent its ceiling', () => {
  it('asks whether to spend as much again, and runs again when told to', async () => {
    const { decide, ...rest } = oneRound({ cart: { file: 'src/cart.js' } }, { build: { scope: ['src/'], files: CART } }, 1);
    const plan = decide!['deliver-intent']![0] as Decision;
    const dear = { value: plan, usage: { promptTokens: 1, completionTokens: 1, costUsd: 3 } };
    const door = frontDoor(emptyRepo(), { ...rest, decide: { 'deliver-intent': [dear, plan] } });

    await door.listener.commission(commissionFor({ spendCeilingUsd: 2 }));
    expect(door.listener.status().parked).toMatchObject([
      { id: 'shop', question: expect.stringMatching(/ceiling of \$2\.00 reached.*up to \$2\.00 more, or stop here/) },
    ]);
    expect((await door.eventsOf('blocked')).filter((event) => event.resolution === 'park')).toHaveLength(1);

    expect((await door.listener.answer('shop', 'continue')).blockers).toEqual([]);
  });
});

describe('where the answer comes from', () => {
  it('is nowhere for a script that ends with its run, so the gate stays shut at once', async () => {
    const door = frontDoor(emptyRepo(), buildsToken(), { listener: { unattended: true } });
    const report = await door.listener.commission(authWork());
    expect(report.blockers.join()).toMatch(/authority gate denied/i);
    expect(door.listener.status().parked).toEqual([]);
    expect(await door.eventsOf('parked')).toEqual([]);
    expect(await door.eventsOf('gate-decision')).toMatchObject([{ goalId: 'login', resolution: 'denied' }]);
  });

  it('can be a daemon that has been restarted since it asked', async () => {
    const repo = emptyRepo();
    const store = new InMemoryEventStore();
    const before = frontDoor(repo, buildsToken(), { store, listener: { holder: 'daemon' } });
    await before.listener.commission(authWork());

    const after = frontDoor(repo, buildsToken(), { store, listener: { holder: 'daemon' } });
    expect(await after.listener.restoreParks()).toEqual(['login']);
    expect((await after.listener.answer('login', 'grant')).blockers).toEqual([]);

    const later = frontDoor(repo, buildsToken(), { store, listener: { holder: 'daemon' } });
    expect(await later.listener.restoreParks()).toEqual([]);
  });

  it('is found for each of two commissions one engine runs at once', async () => {
    const door = frontDoor(
      emptyRepo(),
      oneRound({ token: { file: 'src/auth/token.js' } }, { build: { scope: ['src/auth/'], files: TOKEN } }, 1),
    );
    await Promise.all([
      door.listener.commission(authWork()),
      door.listener.commission(commissionFor({ id: 'schema', scope: ['src/migrations/'] })),
    ]);
    const parked = door.listener.status().parked;
    expect(parked.find((park) => park.id === 'login')?.question).toContain('src/auth/');
    expect(parked.find((park) => park.id === 'schema')?.question).toContain('src/migrations/');
  });
});

describe('a queued job that needs a grant', () => {
  const REPO = 'acme/shop';

  async function fleet(repo: string) {
    let now = 1_000;
    const clock = () => now;
    const store = new InMemoryEventStore();
    const queue = new MemoryJobQueue({ now: clock });
    const worker = async (id: string) => {
      const door = frontDoor(repo, buildsToken(), { store, now: clock });
      await queue.register({ id, repos: [REPO], host: 'test' });
      return {
        ...door,
        loop: new WorkerLoop({ id, repos: [REPO], host: 'test', link: queue, listener: door.listener, store, now: clock, log: () => {} }),
      };
    };
    await queue.enqueue(authWork(), REPO);
    return { store, queue, worker, pass: (ms: number) => (now += ms) };
  }

  it('holds its question on the queue, and goes on with the grant on another worker', async () => {
    const { queue, worker } = await fleet(emptyRepo());
    const first = await worker('w1');
    await first.loop.tick();
    expect(await queue.get('login')).toMatchObject({
      state: 'parked',
      brief: { question: expect.stringContaining('src/auth/'), options: ['grant', 'deny'] },
    });
    expect(await first.listener.restoreParks()).toEqual([]);

    await queue.deregister('w1');
    await queue.answer('login', 'grant', 'sam');
    const second = await worker('w2');
    await second.loop.tick();
    expect(await queue.get('login')).toMatchObject({ state: 'done', workerId: 'w2' });
    expect(await second.eventsOf('resumed')).toMatchObject([{ goalId: 'login', answer: 'grant', by: 'sam' }]);
  });

  it('is not run again once a person refuses, or once the deadline passes', async () => {
    const refused = await fleet(emptyRepo());
    const first = await refused.worker('w1');
    await first.loop.tick();
    await refused.queue.answer('login', 'deny');
    await first.loop.tick();
    expect(await refused.queue.get('login')).toMatchObject({ state: 'failed', detail: expect.stringMatching(/refused/i) });
    expect(await first.eventsOf('decided')).toEqual([]);
    remove();

    const ignored = await fleet(emptyRepo());
    const second = await ignored.worker('w1');
    await second.loop.tick();
    ignored.pass(PERSON_ANSWER_MS);
    await second.loop.tick();
    expect(await ignored.queue.get('login')).toMatchObject({ state: 'blocked' });
    expect((await second.eventsOf('gate-decision')).at(-1)).toMatchObject({ resolution: 'denied' });
    expect((await second.eventsOf('blocked')).at(-1)).toMatchObject({ goalId: 'login', resolution: 'deny' });
    expect(await second.eventsOf('decided')).toEqual([]);
  });
});
