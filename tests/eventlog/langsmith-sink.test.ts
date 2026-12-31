/**
 * The LangSmith trace sink: renders the goal tree as nested runs on LangSmith's
 * batch ingestion API. The assertions follow the published run schema — the
 * `post`/`patch` body, the `dotted_order` invariants, `usage_metadata` — against
 * an injected fetch and timer, so nothing leaves the machine.
 */

import { describe, expect, it } from 'vitest';
import { LangSmithSink, type LangSmithSinkOptions } from '../../src/eventlog/langsmith-sink.js';
import type { FetchLike, TimerControl } from '../../src/eventlog/batch-exporter.js';
import type { LangSmithRun } from '../../src/eventlog/langsmith-encoding.js';
import type { FactoryEvent } from '../../src/contract/events.js';

const KEY = 'lsv2_pt_do_not_log_me';
const T0 = Date.UTC(2026, 0, 2, 3, 4, 5, 6);

const received = (id: string, parentId: string | null, at: number): FactoryEvent => ({
  type: 'goal-received',
  at,
  goalId: id,
  goal: {
    id, type: 'implement', parentId, title: `title of ${id}`, spec: { secretPlan: 'spec body' }, intent: 'production',
    scope: [], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [],
  },
});

const emitted = (id: string, blockers: string[], at: number): FactoryEvent => ({
  type: 'emitted',
  at,
  goalId: id,
  report: {
    artifact: { kind: 'text', text: 'artifact body' }, proof: [], lessons: [], memoriesUsed: [], blockers, findings: [], learned: '',
  },
});

interface Request { url: string; headers: Record<string, string>; body: { post: LangSmithRun[]; patch: LangSmithRun[] } }

function harness(over: Partial<LangSmithSinkOptions> = {}) {
  const requests: Request[] = [];
  const errors: string[] = [];
  let fire: (() => void) | undefined;
  const timer: TimerControl = { set: (cb) => { fire = cb; }, clear: () => { fire = undefined; } };
  const recording: FetchLike = async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) as Request['body'] });
    return { ok: true, status: 202 };
  };
  const sink = new LangSmithSink({ apiKey: KEY, fetch: recording, timer, onError: (m) => errors.push(m), ...over });
  /** Every run as the backend ends up holding it: created, then overwritten by its patch. */
  const runs = (): Map<string, LangSmithRun> => {
    const held = new Map<string, LangSmithRun>();
    for (const { body } of requests) {
      for (const run of [...body.post, ...body.patch]) held.set(run.name, run);
    }
    return held;
  };
  return { sink, requests, errors, runs, tick: () => fire?.() };
}

/** Let fire-and-forget requests settle. */
const settle = () => new Promise<void>((resolve) => { setImmediate(resolve); });

const tree: FactoryEvent[] = [
  received('root', null, T0),
  { type: 'risk-classified', at: T0 + 1, goalId: 'root', risk: 'low' },
  {
    type: 'decided', at: T0 + 100, goalId: 'root', decision: { kind: 'split', children: [] },
    usage: { promptTokens: 100, completionTokens: 20, cachedPromptTokens: 60, costUsd: 0.25 },
  },
  { type: 'child-spawned', at: T0 + 100, goalId: 'root', childId: 'root/a', childType: 'implement', dependsOn: [] },
  received('root/a', 'root', T0 + 101),
  { type: 'step', at: T0 + 200, goalId: 'root/a', index: 0, outputKind: 'tool-calls', usage: { promptTokens: 7, completionTokens: 3 } },
  { type: 'tool-call', at: T0 + 201, goalId: 'root/a', tool: 'read_file', callId: 'c1', outcome: 'refused', reason: 'outside scope' },
  { type: 'tool-call', at: T0 + 201, goalId: 'root/a', tool: 'write_file', callId: 'c2', outcome: 'ran' },
  emitted('root/a', [], T0 + 300),
  { type: 'judge-verdict', at: T0 + 400, goalId: 'root', judgeType: 'judge-integration', tier: 'high', verdict: { pass: true, findings: [] }, usage: { promptTokens: 5, completionTokens: 1 } },
  emitted('root', [], T0 + 401),
];

describe('LangSmithSink — the request', () => {
  it('posts to the batch endpoint with the documented headers, and names the project on every run', async () => {
    const { sink, requests } = harness({ project: 'corellia', workspaceId: 'ws-1' });
    for (const event of tree) sink.emit(event);
    await sink.flush();

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe('https://api.smith.langchain.com/runs/batch');
    expect(requests[0]!.headers).toMatchObject({ 'x-api-key': KEY, 'x-tenant-id': 'ws-1', 'content-type': 'application/json' });
    const sent = [...requests[0]!.body.post, ...requests[0]!.body.patch];
    expect(new Set(sent.map((r) => r.session_name))).toEqual(new Set(['corellia']));
  });

  it('uses a configured endpoint, and leaves the project and workspace to LangSmith when unset', async () => {
    const { sink, requests } = harness({ endpoint: 'http://langsmith.internal/api/v1/' });
    sink.emit(received('root', null, T0));
    await sink.flush();
    expect(requests[0]!.url).toBe('http://langsmith.internal/api/v1/runs/batch');
    expect(requests[0]!.headers).not.toHaveProperty('x-tenant-id');
    expect(requests[0]!.body.post[0]).not.toHaveProperty('session_name');
  });
});

describe('LangSmithSink — the run tree', () => {
  it('nests goals and their steps by the dotted-order rules', async () => {
    const { sink, runs } = harness();
    for (const event of tree) sink.emit(event);
    await sink.flush();

    const held = runs();
    const root = held.get('title of root')!;
    const child = held.get('title of root/a')!;
    expect([...held.values()].map((r) => [r.name, r.run_type])).toEqual([
      ['title of root', 'chain'],
      ['decided', 'llm'],
      ['title of root/a', 'chain'],
      ['step', 'llm'],
      ['read_file', 'tool'],
      ['write_file', 'tool'],
      ['judge-integration', 'llm'],
    ]);

    for (const run of held.values()) {
      const segments = run.dotted_order.split('.').map((segment) => segment.split('Z'));
      expect(segments.at(-1)![0]).toBe(run.start_time.replace(/[-:.Z]/g, ''));
      expect(segments.at(-1)![1]).toBe(run.id);
      expect(run.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(run.trace_id).toBe(root.id);
      expect(segments[0]![1]).toBe(root.id);
      expect(run.parent_run_id).toBe(segments.at(-2)?.[1]);
      expect(run.end_time! >= run.start_time).toBe(true);
    }
    expect(root).not.toHaveProperty('parent_run_id');
    expect(child.parent_run_id).toBe(root.id);
    expect(held.get('write_file')!.parent_run_id).toBe(child.id);
  });

  it('keeps steps that share a millisecond in the order they happened', async () => {
    const { sink, runs } = harness();
    for (const event of tree) sink.emit(event);
    await sink.flush();
    const [first, second] = [runs().get('read_file')!, runs().get('write_file')!];
    expect(first.dotted_order < second.dotted_order).toBe(true);
  });

  it('puts token counts and cost on the model runs only, so a trace is not counted twice', async () => {
    const { sink, runs } = harness();
    for (const event of tree) sink.emit(event);
    await sink.flush();

    expect(runs().get('decided')!.extra.metadata['usage_metadata']).toEqual({
      input_tokens: 100, output_tokens: 20, total_tokens: 120, input_token_details: { cache_read: 60 }, total_cost: 0.25,
    });
    const counted = [...runs().values()].filter((r) => 'usage_metadata' in r.extra.metadata).map((r) => r.run_type);
    expect(new Set(counted)).toEqual(new Set(['llm']));
  });

  it('carries the engine\'s own bookkeeping as events on the goal\'s run', async () => {
    const { sink, runs } = harness();
    for (const event of tree) sink.emit(event);
    await sink.flush();
    expect(runs().get('title of root')!.events).toEqual([
      { name: 'risk-classified', time: '2026-01-02T03:04:05.007000Z' },
      expect.objectContaining({ name: 'child-spawned', 'corellia.child.id': 'root/a' }),
    ]);
  });

  it('sends neither the goal\'s spec nor its artifact', async () => {
    const { sink, requests } = harness();
    for (const event of tree) sink.emit(event);
    await sink.flush();
    const sent = JSON.stringify(requests.map((r) => r.body));
    expect(sent).not.toContain('spec body');
    expect(sent).not.toContain('artifact body');
  });

  it('starts a new trace when the same goal runs again', async () => {
    const { sink, requests } = harness();
    for (const at of [T0, T0 + 5_000]) {
      sink.emit(received('root', null, at));
      sink.emit(emitted('root', [], at + 1));
    }
    await sink.flush();
    expect(new Set(requests[0]!.body.post.map((r) => r.trace_id)).size).toBe(2);
  });

  it('gives a goal whose parent this process never saw a trace of its own', async () => {
    const { sink, runs } = harness();
    sink.emit(received('root/late', 'root', T0));
    await sink.flush();
    const run = runs().get('title of root/late')!;
    expect(run.trace_id).toBe(run.id);
    expect(run).not.toHaveProperty('parent_run_id');
    expect(run.extra.metadata['corellia.root.id']).toBe('root');
  });
});

describe('LangSmithSink — outcomes', () => {
  it('marks blocked goals, blocked reports, and refused tool calls as errors', async () => {
    const { sink, runs } = harness();
    sink.emit(received('asks', null, T0));
    sink.emit({
      type: 'blocked', at: T0 + 9, goalId: 'asks', resolution: 'park',
      brief: { question: 'which region?', options: [], links: [], deadlineMs: 1, onTimeout: 'park' },
    });
    sink.emit(received('fails', null, T0));
    sink.emit({ type: 'tool-call', at: T0 + 1, goalId: 'fails', tool: 'edit_file', callId: 'c', outcome: 'refused', reason: 'no match' });
    sink.emit(emitted('fails', ['dep failed', 'scope'], T0 + 9));
    await sink.flush();

    expect(runs().get('title of asks')).toMatchObject({ error: 'which region?', outputs: { outcome: 'blocked', resolution: 'park' } });
    expect(runs().get('title of fails')).toMatchObject({ error: 'dep failed | scope', outputs: { outcome: 'blocked' } });
    expect(runs().get('edit_file')).toMatchObject({ error: 'no match' });
  });

  it('leaves a delivered goal without an error', async () => {
    const { sink, runs } = harness();
    for (const event of tree) sink.emit(event);
    await sink.flush();
    expect(runs().get('title of root')).toMatchObject({ outputs: { outcome: 'delivered' } });
    expect(runs().get('title of root')).not.toHaveProperty('error');
  });

  it('closes a goal still running at flush as incomplete', async () => {
    const { sink, runs } = harness();
    sink.emit(received('root', null, T0));
    sink.emit({ type: 'step', at: T0 + 50, goalId: 'root', index: 0, outputKind: 'artifact' });
    await sink.flush();
    const run = runs().get('title of root')!;
    expect(run.extra.metadata['factory.incomplete']).toBe(true);
    expect(run.end_time).toBe('2026-01-02T03:04:05.056000Z');
    expect(run.outputs).toEqual({});
  });
});

describe('LangSmithSink — while the tree runs', () => {
  it('shows a goal as soon as it opens and patches it when it closes', async () => {
    const { sink, requests, tick } = harness();
    sink.emit(received('root', null, T0));
    tick();
    await settle();
    expect(requests[0]!.body.post).toHaveLength(1);
    expect(requests[0]!.body.post[0]).not.toHaveProperty('end_time');

    sink.emit(emitted('root', [], T0 + 10));
    tick();
    await settle();
    expect(requests[1]!.body.post).toEqual([]);
    expect(requests[1]!.body.patch).toHaveLength(1);
    expect(requests[1]!.body.patch[0]).toMatchObject({ id: requests[0]!.body.post[0]!.id, end_time: expect.any(String) });
  });

  it('never sends a patch ahead of the post it completes, however slow the backend', async () => {
    let release: (() => void) | undefined;
    const bodies: Request['body'][] = [];
    const slow: FetchLike = (_url, init) => {
      bodies.push(JSON.parse(init.body) as Request['body']);
      return new Promise((resolve) => { release = () => resolve({ ok: true, status: 202 }); });
    };
    const { sink } = harness({ fetch: slow, batchSize: 1 });
    sink.emit(received('root', null, T0));
    sink.emit(emitted('root', [], T0 + 10));
    await settle();
    expect(bodies).toHaveLength(1); // The post is on the wire; the patch waits its turn.
    release!();
    await settle();
    expect(bodies.map((b) => [b.post.length, b.patch.length])).toEqual([[1, 0], [0, 1]]);
  });
});

describe('LangSmithSink — failure discipline', () => {
  it('neither throws nor logs the key when the HTTP client quotes the rejected header', async () => {
    const badKey = `${KEY}\nsecond line`;
    const quoting: FetchLike = async (_url, init) => {
      new Headers(init.headers); // The platform's own error message quotes the header value.
      return { ok: true, status: 202 };
    };
    const { sink, errors } = harness({ apiKey: badKey, fetch: quoting });
    expect(() => sink.emit(received('root', null, T0))).not.toThrow();
    await sink.flush();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('export failed');
    expect(errors[0]).toContain('[redacted]');
    expect(errors[0]).not.toContain(KEY);
  });

  it('never puts the key in a run', async () => {
    const { sink, requests } = harness();
    for (const event of tree) sink.emit(event);
    await sink.flush();
    expect(JSON.stringify(requests.map((r) => r.body))).not.toContain(KEY);
  });
});
