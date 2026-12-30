/** Removing a repo through the console (ADR-054): what goes, what stays, who may still read it, and what stands in the way. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readRemovals } from '../../../src/substrate/pg-repo-removal.js';
import { DB_URL, openConsole, type Browser, type ConsoleHarness } from './console-harness.js';

const REPO = 'acme/widgets';

describe.skipIf(!DB_URL)('removing a repo', () => {
  let console_: ConsoleHarness;
  let acme: string;
  let ada: Browser;
  let wes: Browser;

  beforeEach(async () => {
    console_ = await openConsole('reporemoval');
    const { github, link, ready, signIn } = console_;
    const org = github.org('acme');
    acme = String(org.id);
    github.install(org, ['widgets']);
    github.allow(github.user('ada'), REPO, 'admin');
    github.setRole(github.user('ada'), org, 'admin');
    github.allow(github.user('wes'), REPO, 'push');
    github.setRole(github.user('wes'), org, 'member');
    [ada, wes] = [await signIn('ada'), await signIn('wes')];
    await ready(REPO);
    await link.register({ id: 'w1', repos: [REPO], host: 'box' });
  });
  afterEach(async () => {
    await console_.close();
  });

  const remove = (browser = ada) => browser.request(`/api/repos/${REPO}`, { method: 'DELETE' });
  const why = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
  const changes = async () => (await console_.store.list()).flatMap((e) => (e.type === 'repo-status-changed' ? [`${e.repo} ${e.status} by ${e.actor}`] : []));

  it('forgets the settings and the repo, ends its waiting jobs, and leaves its history to whoever could read it', async () => {
    const { github, job, link, model, pool } = console_;
    await ada.request(`/api/repos/${REPO}`, { method: 'PATCH', body: { ceilingUsd: 3 } });
    await link.setEnvelope(REPO, { limitUsd: 5, periodMs: null });
    await job('parked', REPO, acme, { withEvents: true });
    await link.claim('w1', [REPO]);
    await link.park('parked', 'w1', { question: 'Which colour?', options: [], deadline: console_.now() + 60_000 });
    await job('queued', REPO, acme);

    expect((await remove()).status).toBe(204);
    expect((await ada.request(`/api/repos/${REPO}`)).status).toBe(404);
    expect(await ada.json('/api/repos')).toEqual({ repos: [{ repo: REPO, workers: 1, alive: 1, busy: 0, permission: 'admin' }] });
    expect(await ada.json('/api/repos/available')).toEqual({ repos: [{ repo: REPO, orgId: acme, permission: 'admin' }] });
    expect((await pool.query('SELECT * FROM corellia_envelope')).rows).toEqual([]);
    expect(await changes()).toEqual([`${REPO} enabled by setup`, `${REPO} disabled by ada`]);

    await model.sync();
    for (const id of ['parked', 'queued']) {
      expect(await wes.json(`/api/jobs/${id}`)).toMatchObject({
        job: { status: 'blocked', queue: { brief: null, detail: `${REPO} was removed from the factory by ada. If this work is still wanted, enable the repo again and commission it anew.` } },
      });
    }
    expect((await wes.json<{ events: unknown[] }>('/api/jobs/parked/events')).events.length).toBeGreaterThan(0);
    expect((await wes.request('/api/jobs', { method: 'POST', body: { title: 'More', description: 'x', scope: ['src'], repo: REPO } })).status).toBe(422);

    // Enabled again it starts over, and workers can tell its new clones from the old.
    const again = await ada.request('/api/repos', { method: 'POST', body: { repo: REPO } });
    expect(await again.json()).toMatchObject({ repo: { status: 'ready', ceilingUsd: null, enabledBy: 'ada' } });
    const id = String(github.repo(REPO).id);
    expect(await console_.identity.repos.settings(REPO)).toMatchObject({ githubId: id, removals: 1 });
    expect(await readRemovals(pool, [id])).toEqual(new Map([[id, 1]]));
  });

  it('is refused while a job is running, saying what to do, and possible once that has ended', async () => {
    const { job, link } = console_;
    await job('j1', REPO, acme);
    await link.claim('w1', [REPO]);
    expect(await why(await remove())).toEqual([
      409,
      `${REPO} cannot be removed while a job is running on it. Disable it so that no other job starts, and remove it once that one has finished`,
    ]);
    expect((await ada.request(`/api/repos/${REPO}/disable`, { method: 'POST' })).status).toBe(200);
    expect((await remove()).status).toBe(409);
    await link.finish('j1', 'w1', 'done');
    expect((await remove()).status).toBe(204);
    // It was already announced as taking no jobs.
    expect((await changes()).filter((line) => line.includes('disabled'))).toHaveLength(1);
  });

  it('answers as if there were nothing there the second time', async () => {
    expect((await remove()).status).toBe(204);
    expect(await why(await remove())).toEqual([404, `${REPO} is not enabled`]);
  });

  it('does not reach a repo that has taken the name since, or one read before that', async () => {
    const { github, identity, job, pool } = console_;
    const [read] = await identity.repos.list();
    const successor = String(github.repo(REPO).id + 1000);
    await pool.query('UPDATE corellia_repos SET github_id = $1', [successor]);
    await job('of-the-old-one', REPO, acme);

    // Ada reaches the repo GitHub names so; the registration is another's.
    expect((await remove()).status).toBe(404);
    expect(await identity.repos.remove(read!, 'ada')).toEqual({ outcome: 'not-registered' });
    expect((await identity.repos.list()).map((r) => [r.slug, r.githubId, r.status])).toEqual([[REPO, successor, 'ready']]);
    expect((await pool.query('SELECT state FROM corellia_jobs')).rows).toEqual([{ state: 'queued' }]);
  });
});
