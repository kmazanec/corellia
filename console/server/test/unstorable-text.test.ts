/** What people type reaches the queue whatever characters it holds, and reaches the log of the host never. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DB_URL, openConsole, type ConsoleHarness } from './console-harness.js';

const REPO = 'acme/widgets';

describe.skipIf(!DB_URL)('text a person sent', () => {
  let console_: ConsoleHarness;

  beforeEach(async () => {
    console_ = await openConsole('text');
    await console_.link.register({ id: 'w1', repos: [REPO], host: 'b' });
    await console_.model.sync();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await console_.close();
  });

  const post = (path: string, body: object) => console_.operator(path, { method: 'POST', body });
  const commission = (over: object = {}) => post('/api/jobs', { id: 'a-job', title: 'A task', repo: REPO, description: 'd', ...over });

  it('is queued with a stand-in for the character Postgres cannot hold', async () => {
    const res = await commission({ title: 'ab\u0000c', description: 'x\u0000y', constraints: ['z\u0000'] });
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await console_.queue.get('a-job')).toMatchObject({ title: 'ab\ufffdc', input: { spec: { description: 'x\ufffdy', constraints: ['z\ufffd'] } } });

    await console_.pool.query(`UPDATE corellia_jobs SET state = 'parked', updated_at = updated_at + 1`);
    await console_.model.sync();
    expect((await post('/api/jobs/a-job/answer', { answer: 'y\u0000es' })).status).toBe(200);
    expect(await console_.queue.get('a-job')).toMatchObject({ answer: 'y\ufffdes' });
    for (const path of ['/api/jobs/%00', '/api/proposals/%00']) expect((await console_.operator(path)).status, path).toBe(400);
  });

  it('is not repeated in the log when the database fails on it', async () => {
    const logged: unknown[] = [];
    for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation((...args) => void logged.push(...args));
    await commission();
    await console_.pool.query(`UPDATE corellia_jobs SET state = 'parked', updated_at = updated_at + 1`);
    await console_.model.sync();
    await console_.pool.query(`ALTER TABLE corellia_jobs ADD CONSTRAINT no_more CHECK (false) NOT VALID`);
    const commissioned = await commission({ id: 'b-job', description: 'It fails:\n    at secret (plan.ts:1)' });
    const answered = await post('/api/jobs/a-job/answer', { answer: 'Look:\n    at secret (answer.ts:1)' });
    for (const res of [commissioned, answered]) {
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: expect.stringMatching(/went wrong/) as string });
    }
    expect(logged.join('\n')).toMatch(/POST \/api\/jobs failed: .*23514/);
    expect(logged.join('\n')).not.toContain('secret');
  });
});
