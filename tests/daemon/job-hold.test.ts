import { describe, expect, it } from 'vitest';

import { JOB_LEASE_MS } from '../../src/contract/jobs.js';
import { heldFetch, heldGitToken, JobHold, JobLost } from '../../src/daemon/job-hold.js';

/** A hold whose queue gives each answer in turn, the last one for good. */
function holdOn(...answers: Array<boolean | Error>) {
  let now = 1_000;
  let asked = 0;
  const lines: string[] = [];
  const hold = new JobHold({
    jobId: 'job-1',
    ask: async () => {
      const answer = answers[Math.min(asked++, answers.length - 1)]!;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    now: () => now,
    log: (line) => lines.push(line),
  });
  return { hold, lines, asked: () => asked, advance: (ms: number) => (now += ms) };
}
const down = new Error('connect ECONNREFUSED');

describe('the hold on a job', () => {
  it('lets a run go on without asking for as long as its lease lasts, then asks', async () => {
    const { hold, asked, advance } = holdOn(true);
    advance(JOB_LEASE_MS - 1);
    expect(await hold.refusal()).toBeNull();
    expect(asked()).toBe(0);
    advance(1);
    expect(await hold.refusal()).toBeNull();
    expect(asked()).toBe(1);
    advance(JOB_LEASE_MS - 1);
    expect(await hold.refusal()).toBeNull();
    expect(asked()).toBe(1);
  });

  it('is over once the queue says no, and does not come back', async () => {
    const { hold } = holdOn(false, true);
    expect(hold.lost).toBeNull();
    await hold.beat();
    expect(hold.lost).toBeInstanceOf(JobLost);
    expect(hold.signal.aborted).toBe(true);
    expect(await hold.confirm()).toBe('this worker lost job-1: it was silent for longer than its lease, and the queue took the job back');
  });

  it('refuses a delivery while the queue cannot be asked, and stops the run only when the lease has run out too', async () => {
    const { hold, lines, advance } = holdOn(down);
    expect(await hold.confirm()).toBe("the job queue could not be asked whether job-1 is still this worker's");
    expect(await hold.refusal()).toBeNull();
    advance(JOB_LEASE_MS);
    await hold.beat();
    expect(hold.lost).toBeNull();
    expect(await hold.refusal()).toBe('the job queue has not answered for 60 s, so another worker may have job-1 by now');
    expect(hold.lost).toBeInstanceOf(JobLost);
    expect(lines).toContain('heartbeat failed: Error: connect ECONNREFUSED');
  });

  it('answers model calls itself once it is over, with an error nothing retries', async () => {
    const { hold } = holdOn(false);
    let sent = 0;
    const send = heldFetch(hold, async () => new Response(String(++sent)));
    expect((await send('https://model.example')).ok).toBe(true);
    await hold.beat();
    const answer = await send('https://model.example');
    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain('this worker lost job-1');
    expect(sent).toBe(1);
  });

  it('gives out a token only on a fresh yes from the queue', async () => {
    const { hold, asked } = holdOn(true, down, false);
    const tokens = heldGitToken(hold, { repo: 'acme/widgets', token: async () => ({ ok: true, token: 't' }) });
    expect(tokens.repo).toBe('acme/widgets');
    expect(await tokens.token()).toEqual({ ok: true, token: 't' });
    expect(await tokens.token()).toMatchObject({ ok: false, reason: expect.stringContaining('could not be asked') as string });
    expect(await tokens.token()).toMatchObject({ ok: false, reason: expect.stringContaining('lost job-1') as string });
    expect(asked()).toBe(3);
  });
});
