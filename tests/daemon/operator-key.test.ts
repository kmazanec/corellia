/**
 * The single daemon's own model key refused in the middle of its work: the run
 * stops, says what to do about the key, and learns nothing from it.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { buildLiveEngine } from '../../src/daemon/live-engine.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { Listener } from '../../src/listener/listener.js';
import { scriptedModel, type ModelCall } from './scripted-model.js';

let repoRoot: string;

beforeEach(() => {
  vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-HOUSE');
  repoRoot = mkdtempSync(join(tmpdir(), 'corellia-operator-key-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoRoot, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repoRoot, '.gitignore'), '.corellia/\n');
  git('add', '.');
  git('-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-qm', 'init');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(repoRoot, { recursive: true, force: true });
});

const commission = (id: string) => ({
  id,
  title: 'Add a feature',
  spec: { description: 'Add a feature.' },
  scope: ['src/'],
  budget: { attempts: 3, tokens: 1_000_000, toolCalls: 200, wallClockMs: 60_000 },
});

it('stops the run and says why, then tries the key again on the next', async () => {
  const sent: ModelCall[] = [];
  const model = scriptedModel(sent, 'true');
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const answer = await model(url, init);
    return String(init.body).includes('"run_command"')
      ? new Response(JSON.stringify({ error: { message: 'Insufficient credits' } }), { status: 402 })
      : answer;
  });
  const store = new InMemoryEventStore();
  const engine = buildLiveEngine({ store, sharedStore: new InMemoryEventStore(), sandbox: { repoRoot, declaredScripts: {} } });
  const listener = new Listener({ engine, store });
  const reason = /^the factory's own OpenRouter API key \(OPENROUTER_API_KEY\) is out of credit: top it up/;

  await expect(listener.commission(commission('first'))).rejects.toThrow(reason);

  const events = await store.list();
  expect(events.filter((e) => e.goalId === 'first' && e.type === 'blocked').at(-1)).toMatchObject({
    brief: { question: expect.stringMatching(reason) as string },
    resolution: 'bounce',
  });
  const types = events.map((e) => e.type);
  expect(types).toContain('worktree-preserved');
  expect(types).not.toContain('round-assessed');
  expect(types).not.toContain('blocker-routed');

  const sentByFirst = sent.length;
  await expect(listener.commission(commission('second'))).rejects.toThrow(reason);
  expect(sent.length).toBe(2 * sentByFirst);
}, 30_000);
