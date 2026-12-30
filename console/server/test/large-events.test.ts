/**
 * Events carry whole files, transcripts, and script output. These hold the
 * console to a size for each event it sends and a pace set by whoever reads it,
 * without losing what the server or a browser works out from the events.
 */

import { connect, type AddressInfo, type Socket } from 'node:net';
import { serve, type ServerType } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';

import { createApp } from '../src/api/app.js';
import { LATE_WINDOW, MemoryEventSource } from '../src/events/event-source.js';
import { EVENT_MAX_BYTES, wireEvent, type WireEvent } from '../src/events/wire-event.js';
import { costSummary, projectGoalTree, sampleRun, type FactoryEvent } from '../src/factory.js';
import { ReadModel } from '../src/read-model/read-model.js';
import { readSse } from './read-sse.js';

const TOKEN = 'test-token';
const auth = { authorization: `Bearer ${TOKEN}` };
const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const FILE = `${'const tide = "🌊";\n'.repeat(12_000)}// the end`;
const emitted = (content: string): FactoryEvent => ({
  type: 'emitted',
  at: 50_000,
  goalId: 'big',
  report: { artifact: { kind: 'files', files: [{ path: 'src/tide.ts', content }] }, proof: [], lessons: [], memoriesUsed: [], blockers: ['no tide', 'no moon'], findings: [], learned: '' },
});
const received = (over: Partial<Extract<FactoryEvent, { type: 'goal-received' }>['goal']> = {}): FactoryEvent => ({
  type: 'goal-received',
  at: 1,
  goalId: 'big',
  goal: { id: 'big', type: 'deliver-intent', parentId: null, title: 'Tides', spec: {}, intent: 'production', scope: [], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [], ...over },
});

async function setup(events: FactoryEvent[], stream: { stallMs?: number; recheckMs?: number } = {}) {
  const source = new MemoryEventSource(events);
  const model = new ReadModel(source);
  await model.sync();
  const app = createApp({ model, token: TOKEN, ...stream });
  const get = async <T>(path: string) => (await (await app.request(path, { headers: auth })).json()) as T;
  return { source, model, app, get };
}

describe('an event over the limit', () => {
  it('goes out shortened and marked on every route that lists or streams it, and whole on its own', async () => {
    const { app, get, model } = await setup([received({ spec: { description: FILE } }), emitted(FILE)]);
    const listed = await get<{ events: WireEvent[]; more: boolean }>('/api/jobs/big/events');
    const goal = await get<{ goal: unknown; events: WireEvent[] }>('/api/jobs/big/goals/big');
    const streamed = (await readSse(await app.request('/api/jobs/big/stream', { headers: auth }), 2)).map((m) => JSON.parse(m.data) as WireEvent);

    expect(listed.more).toBe(false);
    for (const events of [listed.events, goal.events, streamed]) {
      expect(events.map((e) => e.seq)).toEqual([1, 2]);
      for (const e of events) expect(bytesOf(e)).toBeLessThan(EVENT_MAX_BYTES + 200);
      const [, report] = events;
      expect(report).toMatchObject({ shortened: { bytes: bytesOf(emitted(FILE)), lists: {} } });
      const { content } = (report!.event as { report: { artifact: { files: { content: string }[] } } }).report.artifact.files[0]!;
      expect(content).toMatch(/… \[shortened: 228,010 characters in all\]$/);
      expect(() => encodeURIComponent(content)).not.toThrow(); // No half of a character.
    }
    expect(bytesOf(goal.goal)).toBeLessThan(EVENT_MAX_BYTES);

    expect(await get('/api/jobs/big/events/2')).toEqual({ seq: 2, event: emitted(FILE) });
    // What the server itself reads is the whole event.
    expect((await get<{ text: string }>('/api/jobs/big/artifacts/body?goalId=big&path=src/tide.ts')).text).toBe(FILE);
    expect(model.job('big')!.eventCount).toBe(2);
  });

  it('is one of the job it is asked of, or not there', async () => {
    const other = sampleRun({ jobId: 'other', title: 'Other', startAt: 1 });
    const { app } = await setup([received(), ...other]);
    expect((await app.request('/api/jobs/big/events/1', { headers: auth })).status).toBe(200);
    for (const path of ['/api/jobs/big/events/2', '/api/jobs/big/events/999', '/api/jobs/none/events/1']) {
      expect((await app.request(path, { headers: auth })).status, path).toBe(404);
    }
    expect((await app.request('/api/jobs/big/events/0', { headers: auth })).status).toBe(400);
  });

  it('leaves a small event exactly as it is', () => {
    const event = emitted('small');
    expect(wireEvent({ seq: 1, event })).toEqual({ seq: 1, event });
  });

  it('still gives a browser the same tree, states, spend, and list lengths', () => {
    const run = sampleRun({ jobId: 'j', title: 'J', startAt: 0, outcome: 'failed' }).map((e) =>
      e.type === 'goal-received' ? { ...e, goal: { ...e.goal, spec: { description: FILE } } } : e.type === 'emitted' ? { ...e, report: { ...e.report, learned: FILE } } : e,
    );
    const sent = run.map((event, i) => wireEvent({ seq: i + 1, event }).event);
    expect(sent).not.toEqual(run);
    expect(projectGoalTree(sent)).toEqual(projectGoalTree(run));
    expect(costSummary(sent)).toEqual(costSummary(run));

    const commits = Array.from({ length: 5_000 }, (_, i) => i.toString(16).padStart(40, '0'));
    const cut = wireEvent({ seq: 1, event: { type: 'worktree-collected', at: 1, goalId: 'j', treeId: 'j', branch: 'b', commits } });
    expect(bytesOf(cut)).toBeLessThanOrEqual(EVENT_MAX_BYTES);
    expect(cut.shortened!.lists).toEqual({ commits: 5_000 });
  });

  it('is cut down however its size is made up', () => {
    const wide = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`key-${i}`, i]));
    let deep: unknown = 'x'.repeat(1_000);
    for (let i = 0; i < 200; i++) deep = { inner: [deep, 'y'.repeat(500)] };
    for (const spec of [wide, { ['k'.repeat(50_000)]: 1 }, { deep }, { many: Array.from({ length: 50 }, () => wide) }, { controls: '\u0001'.repeat(100_000) }]) {
      const sent = wireEvent({ seq: 1, event: received({ spec }) });
      expect(bytesOf(sent)).toBeLessThan(4 * EVENT_MAX_BYTES);
      expect(sent.event).toMatchObject({ goalId: 'big', goal: { id: 'big', title: 'Tides', scope: [], budget: { attempts: 1 } } });
    }
  });

  it('comes in answers of a limited size, each saying whether there is more', async () => {
    const many = Array.from({ length: 900 }, (_, i) => emitted(`${i} ${FILE}`));
    const { get } = await setup([received(), ...many]);
    const seqs: number[] = [];
    for (let more = true, rounds = 0; more && rounds < 10; rounds++) {
      const page = await get<{ events: WireEvent[]; more: boolean }>(`/api/jobs/big/events?limit=5000&after=${seqs.at(-1) ?? 0}`);
      expect(bytesOf(page)).toBeLessThan(5 * 1024 * 1024);
      seqs.push(...page.events.map((e) => e.seq));
      more = page.more;
    }
    expect(seqs).toEqual(Array.from({ length: 901 }, (_, i) => i + 1));
  });
});

describe('a job stream', () => {
  const retry = (detail: string): FactoryEvent => ({ type: 'transport-retry', at: 2, goalId: 'big', detail });

  it('repeats every event that could still have come late, and no older one', async () => {
    const { app, source, model } = await setup([received()]);
    const after = 5_000;
    for (const seq of [after - LATE_WINDOW - 1, after - LATE_WINDOW, after]) source.push(retry(String(seq)), seq);
    await model.sync();
    const messages = await readSse(await app.request('/api/jobs/big/stream', { headers: { ...auth, 'last-event-id': String(after) } }), 3);
    expect(messages.map((m) => m.id ?? m.event)).toEqual([String(after - LATE_WINDOW), String(after), 'caught-up']);
  });

  it('makes a message only when the reader has room for it', async () => {
    const { app, source, model } = await setup([received()]);
    const res = await app.request('/api/jobs/big/stream', { headers: auth });
    const reader = res.body!.getReader();
    await reader.read();
    // An event is shortened when it is about to be sent. One nobody has asked for yet is not touched.
    let touched = 0;
    for (let i = 0; i < 200; i++) {
      const event = retry(String(i));
      Object.defineProperty(event, 'toJSON', { value: () => (touched++, { ...event }), enumerable: false });
      source.push(event);
    }
    await model.sync();
    await new Promise((r) => setTimeout(r, 400));
    expect(touched).toBeLessThan(20);
    await reader.cancel();
  });

  it('disconnects a client that stops reading, lets go of it, and gives it the rest when it comes back', async () => {
    const { app, model } = await setup([received(), ...Array.from({ length: 3_000 }, (_, i) => emitted(`${i} ${FILE}`))], { stallMs: 200 });
    const holders = new Set<object>();
    const subscribe = model.subscribeJobs.bind(model);
    model.subscribeJobs = (fn) => {
      const release = subscribe(fn);
      const held = {};
      holders.add(held);
      return () => {
        release();
        holders.delete(held);
      };
    };
    const server = await listening(app.fetch);
    const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
    cleanups.push(() => socket.destroy());
    socket.write(`GET /api/jobs/big/stream HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${TOKEN}\r\n\r\n`);
    // Reads the first of it, then nothing.
    await new Promise((resolve) => socket.once('data', resolve));
    socket.pause();
    expect(holders.size).toBe(1);
    await until(() => holders.size === 0);

    const got = await rest(socket);
    expect(got.length).toBeGreaterThan(0);
    expect(got.at(-1)!).toBeLessThan(3_001);

    const last = got.at(-1)!;
    const resumed = await readSse(await app.request('/api/jobs/big/stream', { headers: { ...auth, 'last-event-id': String(last) } }), 3_001 - Math.max(0, last - LATE_WINDOW - 1));
    expect(new Set([...got, ...resumed.map((m) => Number(m.id))]).size).toBe(3_001);
  });
});

async function listening(fetch: Parameters<typeof serve>[0]['fetch']): Promise<ServerType> {
  const server = await new Promise<ServerType>((resolve) => {
    const s = serve({ fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(s));
  });
  cleanups.push(() => server.close());
  return server;
}

async function until(holds: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !holds(); i++) await new Promise((r) => setTimeout(r, 25));
  expect(holds()).toBe(true);
}

/** The ids of the events that reached a socket before it was closed, whole ones only. */
async function rest(socket: Socket): Promise<number[]> {
  let text = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => (text += String(chunk)));
  const closed = new Promise((resolve) => socket.once('close', resolve));
  socket.on('error', () => {});
  socket.resume();
  await closed;
  return [...text.matchAll(/^id: (\d+)\ndata: .*\n\n/gm)].map((m) => Number(m[1]));
}
