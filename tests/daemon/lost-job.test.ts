/**
 * A worker whose job the queue has given to another (ADR-051): its run stops
 * where it is, delivers nothing, and leaves the job's row alone.
 *
 * The worker loop, the engine, its tools and git are real; the model provider and
 * GitHub's REST API are scripted, and `https://github.com/` is a local bare repo.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { JOB_LEASE_MS } from '../../src/contract/jobs.js';
import { buildJobEngine } from '../../src/daemon/job-engine.js';
import { pinnedRuns } from '../../src/daemon/job-runs.js';
import { WorkerLoop } from '../../src/daemon/worker-loop.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import { scriptedModel, type ModelCall } from './scripted-model.js';

const REPO = 'acme/widgets';

let dir: string;
let checkout: string;
let bare: string;

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = mkdtempSync(join(tmpdir(), 'corellia-lost-'));
  checkout = join(dir, 'checkout');
  bare = join(dir, 'bare');
  execFileSync('git', ['init', '-q', '-b', 'main', checkout]);
  git(checkout, 'config', 'user.email', 'test@example.com');
  git(checkout, 'config', 'user.name', 'Test');
  writeFileSync(join(checkout, 'README.md'), '# widgets\n');
  writeFileSync(join(checkout, '.gitignore'), '.corellia/\n');
  git(checkout, 'add', '.');
  git(checkout, 'commit', '-qm', 'init');
  git(dir, 'clone', '-q', '--bare', checkout, bare);
  git(checkout, 'remote', 'add', 'origin', `https://github.com/${REPO}.git`);
  git(checkout, 'config', `url.${bare}.pushInsteadOf`, `https://github.com/${REPO}.git`);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** Whether a model request is the one a leaf holding `tool` makes after `turn` tool results. */
const asks = (tool: string, turn: number) => (body: string): boolean => {
  const request = JSON.parse(body) as { messages: Array<{ role: string }>; tools?: Array<{ function: { name: string } }> };
  const holds = (request.tools ?? []).some((t) => t.function.name === tool);
  return holds && request.messages.filter((m) => m.role === 'tool').length === turn;
};

interface Loss {
  /** The model call during which the queue gives the job to w2. */
  during: (body: string) => boolean;
  /** How the worker can tell: its heartbeats, its own clock, or nothing until it asks. */
  noticedBy: 'heartbeat' | 'clock' | 'asking';
  /** What the build leaf runs in its shell. */
  command?: string;
  /** Lose the job this long after the call was answered, rather than before. */
  afterMs?: number;
}

/** Run a job on w1 until it is done or stopped, with w2 given the job part-way. */
async function runLosing({ during, noticedBy, command = 'true', afterMs }: Loss) {
  let queueNow = Date.now();
  const queue = new MemoryJobQueue({ now: () => queueNow });
  const store = new InMemoryEventStore();
  const calls: ModelCall[] = [];
  const prs: string[] = [];
  const lines: string[] = [];
  let callsAtLoss: number | null = null;

  const heartbeats = vi.spyOn(queue, 'heartbeat');
  const lose = async () => {
    queueNow += JOB_LEASE_MS + 1;
    expect((await queue.claim('w2', [REPO]))?.job.id).toBe('job-1');
    callsAtLoss = calls.length;
    const before = heartbeats.mock.calls.length;
    // Two more, so that one asked after the job had gone has been answered.
    if (noticedBy === 'heartbeat' && afterMs === undefined) await vi.waitFor(() => expect(heartbeats.mock.calls.length).toBeGreaterThan(before + 2));
  };
  const model = scriptedModel(calls, command);
  const jobs = buildJobEngine({
    store,
    sharedStore: new InMemoryEventStore(),
    patterns: new InMemoryPatternStore(),
    host: { OPENROUTER_API_KEY: 'sk-or-HOUSE', GITHUB_TOKEN: 'ghp_HOUSE' },
    workspace: { repoRoot: checkout },
    gitFor: async () => null,
    modelFetch: (async (url: string, init: RequestInit) => {
      const answer = await model(url, init);
      if (callsAtLoss === null && during(String(init.body))) {
        if (afterMs === undefined) await lose();
        else setTimeout(() => void lose(), afterMs);
      }
      return answer;
    }) as typeof fetch,
    githubFetch: async (url) => {
      prs.push(url);
      return { ok: true, status: 201, json: async () => ({ html_url: `https://github.com/${REPO}/pull/1`, number: 1 }) } as never;
    },
  });
  const startedAt = Date.now();
  const loop = new WorkerLoop({
    id: 'w1',
    repos: [REPO],
    host: 'test',
    link: queue,
    openJob: pinnedRuns(checkout, { jobs, store, log: { scopeReads: () => {} } }),
    store,
    heartbeatMs: noticedBy === 'heartbeat' ? 10 : 3_600_000,
    now: noticedBy === 'clock' ? () => queueNow : () => startedAt,
    log: (line) => lines.push(line),
  });
  for (const id of ['w1', 'w2']) await queue.register({ id, repos: [REPO], host: 'test' });
  const budget = { attempts: 3, tokens: 1_000_000, toolCalls: 200, wallClockMs: 120_000 };
  await queue.enqueue({ id: 'job-1', title: 'Add a feature', spec: { description: 'Add it.' }, scope: ['src/'], budget }, REPO);
  await loop.tick();

  const branches = git(bare, 'branch', '--list', 'tree/*').trim();
  return { queue, store, lines, prs, branches, callsAfterLoss: calls.length - callsAtLoss! };
}

/** What holds however and whenever the job was lost. */
async function expectLeftToW2({ queue, store, lines, prs }: Awaited<ReturnType<typeof runLosing>>) {
  expect(await queue.get('job-1')).toMatchObject({ state: 'running', workerId: 'w2', attempts: 2, detail: null });
  expect((await queue.workers()).map((w) => w.currentJobId)).toEqual([null, 'job-1']);
  expect(lines.at(-1)).toMatch(/^job-1 stopped: this worker lost job-1/);
  expect(prs).toEqual([]);
  const types = (await store.list()).map((e) => e.type);
  expect(types).toContain('worktree-preserved');
  expect(types).not.toContain('parked');
  expect(types).not.toContain('blocker-routed');
}

describe('a run whose job was given to another worker', () => {
  it.each(['heartbeat', 'clock'] as const)('starts no model call, tool or check once its %s says so', async (noticedBy) => {
    const ran = join(dir, 'ran');
    const run = await runLosing({ during: asks('run_command', 0), noticedBy, command: `touch ${ran}` });
    expect(run.callsAfterLoss).toBe(0);
    expect(existsSync(ran)).toBe(false);
    expect((await run.store.list()).filter((e) => e.type === 'script-ran')).toEqual([]);
    expect(run.branches).toBe('');
    await expectLeftToW2(run);
  });

  it('ends the command it has running', async () => {
    const survived = join(dir, 'survived');
    const startedAt = performance.now();
    const run = await runLosing({ during: asks('run_command', 0), noticedBy: 'heartbeat', command: `sleep 25; touch ${survived}`, afterMs: 300 });
    expect(performance.now() - startedAt).toBeLessThan(20_000);
    expect(existsSync(survived)).toBe(false);
    expect(run.callsAfterLoss).toBe(0);
    await expectLeftToW2(run);
  });

  it.each([
    ['pushes nothing', 0, ''],
    ['opens no pull request for what it had pushed', 1, 'tree/job-1'],
  ])('that has not heard of it asks before it delivers, and %s', async (_what, turn, pushed) => {
    const run = await runLosing({ during: asks('push_branch', turn), noticedBy: 'asking' });
    expect(run.branches).toMatch(pushed === '' ? /^$/ : new RegExp(`^${pushed}`));
    await expectLeftToW2(run);
  });
});
