/**
 * The factory's pull requests over the API: who may see one and who may direct it,
 * what is shown of what strangers wrote, and that a direction takes effect.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { z } from '@hono/zod-openapi';

import type { PullRequest, RevisionInFull } from '../src/api/pull-request-schemas.js';
import type { Goal } from '../src/factory.js';
import { DB_URL, MINUTE, type Browser } from './console-harness.js';
import type { FakePull } from './fake-pull-requests.js';
import { openPullRequests, REPO, type PullRequestHarness } from './opened-pull-request.js';

type Shown = z.infer<typeof PullRequest>;
interface OfJob {
  opened: Shown[];
  revision: z.infer<typeof RevisionInFull> | null;
}

describe.skipIf(!DB_URL)('the pull request API', () => {
  let h: PullRequestHarness;
  let pull: FakePull;
  let ana: Browser;

  beforeEach(async () => {
    h = await openPullRequests('prroutes');
    const { github } = h.console;
    github.allow(github.user('rae'), REPO, 'pull');
    const other = github.org('other');
    github.install(other, ['thing']);
    github.allow(github.user('olu'), 'other/thing', 'admin');
    pull = await opened('job-1', 7);
    pull.check('test', 'success');
    ana = await h.console.signIn('ana');
  });
  afterEach(() => h.console.close());

  /** Have a worker take the job up, as far as the goal that touches the pull request. */
  const begun = async (jobId: string, last: string) => {
    const goal = (id: string, parentId: string | null): Goal => ({ id, parentId, type: 'deliver-intent', title: 'Add search', spec: {}, intent: 'production', scope: [], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [] });
    for (const g of [goal(jobId, null), goal(`${jobId}/${last}`, jobId)]) await h.console.store.append({ type: 'goal-received', at: h.console.now(), goalId: g.id, goal: g });
  };
  const opened = async (jobId: string, number: number) => {
    await begun(jobId, 'open-pr');
    return h.opened(jobId, number);
  };
  const list = async (browser: Browser, query = '') => {
    await h.console.model.sync();
    return (await browser.json<{ pullRequests: Shown[] }>(`/api/pull-requests${query}`)).pullRequests;
  };
  const only = async () => (await list(ana))[0]!;
  const ofJob = async (jobId: string) => {
    await h.console.model.sync();
    return ana.json<OfJob>(`/api/jobs/${jobId}/pull-requests`);
  };
  const stop = (browser: Browser, number = 7) => browser.request(`/api/jobs/job-1/pull-requests/${number}/stop`, { method: 'POST' });
  const resume = (browser: Browser, body: unknown = {}) => browser.request('/api/jobs/job-1/pull-requests/7/resume', { method: 'POST', body });
  const told = async () => (await h.log('pr-directed')).map(({ jobId, event: { at: _at, ...event } }) => ({ jobId, ...event }));
  const revisions = async () => (await h.revisions()).map((j) => j.state);
  /** `ana` asks for something, and the factory queues a revision to do it. */
  const asked = async (body: string) => {
    const { id } = pull.comment('ana', 'src/a.ts', 3, body);
    h.console.advance(5 * MINUTE);
    await h.poll();
    return { item: `comment-${id}`, jobId: (await h.revisions()).at(-1)!.id };
  };

  it('is seen by whoever sees the job that opened it, and directed by whoever may write to its repo', async () => {
    const [rae, olu] = [await h.console.signIn('rae'), await h.console.signIn('olu')];
    expect((await list(rae)).map((p) => p.number)).toEqual([7]);
    expect(await list(olu)).toEqual([]);
    expect((await olu.request('/api/jobs/job-1/pull-requests')).status).toBe(404);
    for (const act of [stop, resume]) {
      expect((await act(rae)).status).toBe(403);
      expect((await act(olu)).status).toBe(404);
      expect((await act(h.console.browser())).status).toBe(401);
    }
    expect((await stop(ana, 8)).status).toBe(404);
    expect(await told()).toEqual([]);
    expect((await h.console.operator('/api/jobs/job-1/pull-requests/7/stop', { method: 'POST' })).status).toBe(200);
    expect(await told()).toMatchObject([{ by: 'operator token' }]);
  });

  it('says why one has not been looked at: its job is still at work, or its repo is not followed or not enabled', async () => {
    const { repos } = h.console.identity;
    const why = async () => (await list(ana)).map((p) => [p.number, p.beingWritten, p.unwatched]).sort();
    await begun('job-2', 'open-pr');
    await h.opened('job-2', 8, 'running');
    expect(await why()).toEqual([[7, false, null], [8, true, null]]);

    await repos.configure(REPO, { followPullRequests: false }, 'ana');
    expect(await why()).toEqual([[7, false, 'not-followed'], [8, true, 'not-followed']]);
    expect((await resume(ana)).status).toBe(422);

    await repos.configure(REPO, { followPullRequests: true }, 'ana');
    await repos.disable(REPO, 'ana');
    expect(await why()).toEqual([[7, false, 'repo-not-enabled'], [8, true, 'repo-not-enabled']]);
    expect((await resume(ana)).status).toBe(422);
    expect(await told()).toEqual([]);
  });

  it('lists open ones first, each with its standing, its revisions, and what is left to spend', async () => {
    const { item, jobId } = await asked('Rename this');
    h.console.advance(MINUTE);
    const merged = await opened('job-2', 8);
    merged.merge('ben');
    await h.poll();

    const shown = await list(ana);
    expect(shown.map((p) => [p.number, p.standing?.is ?? null, p.ended?.as ?? null])).toEqual([
      [7, 'revising', null],
      [8, null, 'merged'],
    ]);
    expect(shown[0]).toMatchObject({
      url: pull.url,
      repo: REPO,
      title: 'Add search',
      openedBy: 'job-1',
      revisions: [{ jobId, round: 1, status: 'queued', items: [{ id: item, kind: 'comment', by: 'ana', check: null, outcome: null }] }],
      directed: null,
      money: { allowedUsd: 10, leftUsd: 10 },
      beingWritten: false,
      unwatched: null,
    });
    expect(shown[1]!.ended).toMatchObject({ by: 'ben' });
    expect((await list(ana, '?repo=Acme/Widgets')).map((p) => p.number)).toEqual([7, 8]);
    expect(await list(ana, '?repo=acme/other')).toEqual([]);
  });

  it('gives a revision what it was asked in words, bounded and without the factory\'s own frame, and its answers', async () => {
    const words = '<img src=x onerror=alert(1)>\n[here](javascript:alert(1))\n> quoted';
    const { item, jobId } = await asked(`${words}\n${'y'.repeat(60_000)}`);
    const { revision, opened } = await ofJob(jobId);
    expect(opened).toEqual([]);
    expect(revision).toMatchObject({ round: 1, pullRequest: { number: 7 }, items: [{ id: item, by: 'ana', path: 'src/a.ts', line: 3, answer: null }] });
    const { text } = revision!.items[0]!;
    expect(text!.startsWith(words)).toBe(true);
    expect(text).not.toContain('QUOTED EVIDENCE');
    expect(text!.length).toBeLessThan(6_100);

    await begun(jobId, 'update-pr');
    await h.finish(jobId, { push: pull, answers: [item] });
    expect((await ofJob(jobId)).revision!.items).toMatchObject([{ outcome: 'done', answer: { text: 'Done.' } }]);
    // The job that opened it links to its revisions, without what anybody wrote.
    const origin = await ofJob('job-1');
    expect(origin.revision).toBeNull();
    expect(origin.opened).toMatchObject([{ revisions: [{ jobId, items: [{ id: item, outcome: 'done' }] }] }]);
    expect(JSON.stringify(origin)).not.toContain('onerror');
  });

  it('stops: takes back a revision nobody has started, and leaves the pull request alone from then on', async () => {
    await asked('Rename this');
    expect(await revisions()).toEqual(['queued']);
    const res = await stop(ana);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ pullRequest: { directed: { action: 'stop', by: 'ana' }, revisions: [{ status: 'cancelled' }] } });
    expect(await told()).toEqual([{ jobId: 'job-1', type: 'pr-directed', goalId: 'job-1', url: pull.url, action: 'stop', by: 'ana' }]);

    await h.console.pullRequests.idle();
    expect((await only()).standing).toMatchObject({ is: 'stopped', reason: 'ana told the factory to leave this pull request alone.' });
    await h.poll();
    expect(await revisions()).toEqual(['cancelled']);
  });

  it('resumes: looks at once, and adds the dollars given to what may be spent', async () => {
    await asked('Rename this');
    await stop(ana);
    await h.console.pullRequests.idle();
    h.console.advance(MINUTE);
    const res = await resume(ana, { allowUsd: 4 });
    expect(await res.json()).toMatchObject({ pullRequest: { directed: { action: 'resume', by: 'ana' }, money: { allowedUsd: 14 } } });
    expect((await told()).at(-1)).toMatchObject({ action: 'resume', by: 'ana', allowUsd: 4 });
    // Nobody polls: the direction itself has the watch look.
    await vi.waitFor(async () => expect(await revisions()).toEqual(['cancelled', 'queued']));
    await h.console.pullRequests.idle();
  });

  it('gives no more than the repo allows a job, or than the org\'s cap has room for', async () => {
    const { identity } = h.console;
    await identity.repos.configure(REPO, { ceilingUsd: 5 }, 'ada');
    const refused = async (body: unknown) => {
      const res = await resume(ana, body);
      return [res.status, ((await res.json()) as { error: string }).error];
    };
    expect(await refused({ allowUsd: 6 })).toEqual([422, 'acme/widgets allows at most $5 a job']);
    for (const allowUsd of [0, -1, 1001, '3']) expect((await refused({ allowUsd }))[0], String(allowUsd)).toBe(400);
    expect((await refused({ dollars: 3 }))[0]).toBe(400);

    await identity.spendCaps.capOrg(h.orgId, { capUsd: 3, by: 'ada' });
    const [status, why] = await refused({ allowUsd: 4 });
    expect(status).toBe(422);
    // Ana works on the repo and does not belong to the org, so is not told what it spends.
    expect(why).toMatch(/spend cap of acme leaves too little/);
    expect(why).not.toContain('$');
    expect(await told()).toEqual([]);
    expect((await resume(ana)).status).toBe(200);
  });

  it('takes dollars only from somebody who has room for them under their own cap, whoever the job is for', async () => {
    const { identity, github } = h.console;
    const ben = await h.console.signIn('ben');
    const cap = (login: string, capUsd: number | null) => identity.spendCaps.capUser(h.orgId, String(github.user(login).id), { capUsd, by: 'ada' });
    await cap('ben', 1);
    expect((await resume(ben, { allowUsd: 4 })).status).toBe(422);
    expect((await resume(ana, { allowUsd: 4 })).status).toBe(200);
    await cap('ben', null);
    await cap('ana', 1);
    expect((await resume(ben, { allowUsd: 4 })).status).toBe(422);
    expect(await told()).toHaveLength(1);
    expect((await resume(ben)).status).toBe(200);
  });

  it('shows no sum for improvement work that its envelope bounds, and takes no dollars for it', async () => {
    await h.console.pool.query(`UPDATE corellia_jobs SET kind = 'improvement', input = input - 'spendCeilingUsd'`);
    expect((await only()).money).toMatchObject({ allowedUsd: null, leftUsd: null });
    const res = await resume(ana, { allowUsd: 4 });
    expect([res.status, await res.json()]).toEqual([422, { error: expect.stringContaining('standing envelope of acme/widgets') }]);
    expect((await resume(ana)).status).toBe(200);
  });

  it('directs nothing that has ended, and does not promise to go on where pull requests are not followed', async () => {
    await h.console.identity.repos.configure(REPO, { followPullRequests: false }, 'ada');
    expect((await only()).unwatched).toBe('not-followed');
    expect(await (await resume(ana)).json()).toEqual({ error: expect.stringContaining('not set to follow pull requests on acme/widgets') });

    pull.merge('ben');
    await h.poll();
    for (const act of [stop, resume]) {
      const res = await act(ana);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: expect.stringContaining('was merged') });
    }
    expect(await told()).toEqual([]);
  });
});
