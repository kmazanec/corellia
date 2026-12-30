/**
 * Who may see and steer what, on every route, as GitHub's answers change.
 *
 * The cast: `acme` installed the App on `widgets` and `secret`; `globex` on
 * `ledger`. Ada writes to `widgets`, Rita only reads it, Olaf belongs to acme but
 * can reach neither job's repo, Gus belongs to globex, and Sid to nothing.
 */

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { authenticate, identifier, type ApiEnv } from '../src/api/auth.js';
import { requireFactoryAdmin, requireOrgAdmin, requireOrgMember, requireRepoPermission } from '../src/api/authorization.js';
import { PgEventStore } from '../src/factory.js';
import { DB_URL, MINUTE, openConsole, TOKEN, type Browser, type ConsoleHarness } from './console-harness.js';

interface Listed {
  jobs: { jobId: string }[];
  cursor: number;
}

const commission = { title: 'Add rate limiting', description: 'Throttle the ingress', scope: ['src/new'] };

describe.skipIf(!DB_URL)('authorization', () => {
  let console_: ConsoleHarness;
  let acme: { id: number; login: string; type: 'Organization' | 'User' };
  let globex: typeof acme;
  let acmeInstall: number;

  beforeEach(async () => {
    console_ = await openConsole('authz', { recheckMs: 50 });
    const { github, link, job, ready } = console_;
    acme = github.org('acme');
    globex = github.org('globex');
    acmeInstall = github.install(acme, ['widgets', 'secret', 'misc']);
    github.install(globex, ['ledger']);
    github.allow(github.user('ada'), 'acme/widgets', 'push');
    github.setRole(github.user('ada'), acme, 'member');
    github.allow(github.user('rita'), 'acme/widgets', 'pull');
    github.allow(github.user('olaf'), 'acme/misc', 'admin');
    github.setRole(github.user('olaf'), acme, 'member');
    github.allow(github.user('gus'), 'globex/ledger', 'admin');

    await link.register({ id: 'w1', repos: ['acme/widgets', 'acme/secret', 'globex/ledger'], host: 'box-1' });
    await job('widget-job', 'acme/widgets', String(acme.id), { withEvents: true });
    await job('secret-job', 'acme/secret', String(acme.id), { withEvents: true });
    await job('ledger-job', 'globex/ledger', String(globex.id), { withEvents: true });
    await job('operator-job', 'acme/widgets', null);
    await ready('acme/widgets');
  });
  afterEach(async () => {
    await console_.close();
  });

  const listed = async (browser: Browser) => (await browser.json<Listed>('/api/jobs')).jobs.map((j) => j.jobId).sort();
  const post = (browser: Browser, path: string, body?: unknown) => browser.request(path, { method: 'POST', ...(body === undefined ? {} : { body }) });

  /** Every route that names a job, with a request that would work for someone allowed. */
  const jobRoutes = (id: string): [string, string, unknown?][] => [
    ['GET', `/api/jobs/${id}`],
    ['GET', `/api/jobs/${id}/events`],
    ['GET', `/api/jobs/${id}/events/1`],
    ['GET', `/api/jobs/${id}/goals/${id}`],
    ['GET', `/api/jobs/${id}/artifacts`],
    ['GET', `/api/jobs/${id}/artifacts/body?goalId=${id}.1&path=notes.md`],
    ['GET', `/api/jobs/${id}/artifacts/diff?path=notes.md`],
    ['GET', `/api/jobs/${id}/stream`],
    ['POST', `/api/jobs/${id}/answer`, { answer: 'yes' }],
    ['POST', `/api/jobs/${id}/cancel`],
  ];

  it('refuses strangers on every route the API document lists, except the open ones', async () => {
    const doc = (await (await console_.app.request('/api/openapi.json')).json()) as { paths: Record<string, Record<string, unknown>> };
    const open = ['/me', '/auth/login', '/auth/callback', '/setup/github-app/callback', '/github/webhook', '/github/setup', '/billing/webhook'];
    const closed = Object.entries(doc.paths).filter(([path]) => !open.includes(path));
    expect(closed.length).toBeGreaterThanOrEqual(12);
    for (const [path, methods] of closed) {
      for (const method of Object.keys(methods)) {
        const res = await console_.app.request(`/api${path.replace(/\{\w+\}/g, 'x')}`, { method: method.toUpperCase() });
        expect(res.status, `${method} ${path}`).toBe(401);
      }
    }
    for (const path of ['/api/stream', '/api/jobs/widget-job/stream']) expect((await console_.app.request(path)).status).toBe(401);
  });

  it('shows a signed-in user with no org nothing at all', async () => {
    const sid = await console_.signIn('sid');
    expect(await sid.json('/api/jobs')).toEqual({ jobs: [], cursor: 0 });
    expect(await sid.json('/api/workers')).toEqual({ workers: [] });
    expect(await sid.json('/api/repos')).toEqual({ repos: [] });
    expect(await sid.json('/api/orgs')).toEqual({ orgs: [] });
    expect(await sid.json('/api/stats/goal-types?window=all')).toEqual({ window: 'all', jobs: 0, types: [] });
    expect((await post(sid, '/api/jobs', { ...commission, repo: 'acme/widgets' })).status).toBe(404);
  });

  it('lists each user the jobs of repos they can read, and the operator everything', async () => {
    expect(await listed(await console_.signIn('ada'))).toEqual(['widget-job']);
    expect(await listed(await console_.signIn('rita'))).toEqual(['widget-job']);
    expect(await listed(await console_.signIn('olaf'))).toEqual([]);
    expect(await listed(await console_.signIn('gus'))).toEqual(['ledger-job']);
    const all = (await (await console_.operator('/api/jobs')).json()) as Listed;
    expect(all.jobs).toHaveLength(4);
    expect(all.cursor).toBe(console_.model.cursor);
  });

  it('answers 404 for a hidden job on every route, exactly as for one that does not exist', async () => {
    for (const login of ['olaf', 'gus', 'sid']) {
      const browser = await console_.signIn(login);
      for (const [method, path, body] of jobRoutes('widget-job')) {
        const hidden = await browser.request(path, { method, ...(body ? { body } : {}) });
        const missing = await browser.request(path.replaceAll('widget-job', 'nothing-here'), { method, ...(body ? { body } : {}) });
        expect(hidden.status, `${login} ${method} ${path}`).toBe(404);
        expect((await hidden.text()).replaceAll('widget-job', 'X')).toBe((await missing.text()).replaceAll('nothing-here', 'X'));
      }
    }
    expect((await (await console_.signIn('ada')).request('/api/jobs/operator-job')).status).toBe(404);
  });

  it('lets a reader watch but not steer', async () => {
    const rita = await console_.signIn('rita');
    expect((await rita.request('/api/jobs/widget-job')).status).toBe(200);
    expect((await post(rita, '/api/jobs/widget-job/cancel')).status).toBe(403);
    expect((await post(rita, '/api/jobs/widget-job/answer', { answer: 'x' })).status).toBe(403);
    expect((await post(rita, '/api/jobs', { ...commission, repo: 'acme/widgets' })).status).toBe(403);
  });

  it('records the org and the person on a commission, and lets a writer cancel it', async () => {
    const ada = await console_.signIn('ada');
    const res = await post(ada, '/api/jobs', { ...commission, repo: 'ACME/Widgets' });
    expect(res.status).toBe(201);
    const { job } = (await res.json()) as { job: { jobId: string; queue: unknown } };
    expect(job.queue).toMatchObject({ repo: 'acme/widgets', orgId: String(acme.id), commissionedBy: 'ada' });
    expect(await console_.queue.get(job.jobId)).toMatchObject({ orgId: String(acme.id), commissionedBy: 'ada' });
    expect((await post(ada, `/api/jobs/${job.jobId}/cancel`)).status).toBe(200);
  });

  it('refuses repo names crafted to borrow someone else\'s access', async () => {
    const ada = await console_.signIn('ada');
    for (const repo of ['acme/secret', 'globex/widgets', 'acme/widgets/../secret', 'acme/widgets%2F..%2Fsecret', 'acme/widgets ', '/acme/widgets', 'widgets']) {
      expect((await post(ada, '/api/jobs', { ...commission, repo })).status, repo).toBe(404);
    }
  });

  it('does not let a user probe for job ids', async () => {
    const gus = await console_.signIn('gus');
    const probe = async (id: string) => {
      const res = await post(gus, '/api/jobs', { ...commission, repo: 'globex/ledger', id });
      return [res.status, await res.text()];
    };
    expect(await probe('widget-job')).toEqual(await probe('unused-id'));
  });

  it('puts the operator\'s commission in the org whose installation covers the repo', async () => {
    const orgOf = async (id: string) => (await console_.queue.get(id))?.orgId;
    const send = (id: string, repo: string) => console_.operator('/api/jobs', { method: 'POST', body: { ...commission, id, repo } });
    expect((await send('by-script', 'acme/widgets')).status).toBe(201);
    expect(await orgOf('by-script')).toBe(String(acme.id));
    expect(await console_.queue.get('by-script')).toMatchObject({ commissionedBy: null });

    await console_.link.register({ id: 'w2', repos: ['pinned-checkout', 'initech/tps'], host: 'box-2' });
    expect((await send('pinned', 'pinned-checkout')).status).toBe(201);
    expect((await send('not-installed', 'initech/tps')).status).toBe(201);
    expect([await orgOf('pinned'), await orgOf('not-installed')]).toEqual([null, null]);

    console_.github.suspend(acmeInstall);
    expect((await send('while-suspended', 'acme/widgets')).status).toBe(422);
  });

  it('hides a job whose repo name has passed to another account', async () => {
    const { github, job } = console_;
    // The old acme is gone; someone registers the name again and recreates the repo.
    await job('old-owner-job', 'umbra/app', '999999');
    const squatter = github.user('umbra');
    github.install(squatter, ['app']);
    github.allow(squatter, 'umbra/app', 'admin');
    const browser = await console_.signIn('umbra');
    expect(await browser.json('/api/orgs')).toMatchObject({ orgs: [{ login: 'umbra', status: 'active' }] });
    expect(await listed(browser)).toEqual([]);
    expect((await browser.request('/api/jobs/old-owner-job')).status).toBe(404);
  });

  it('keeps counts, cursors, and the fleet to what the caller may see', async () => {
    const { link, model } = console_;
    // The one shared worker is running a job only acme's secret-readers may know of.
    await console_.pool.query(`UPDATE corellia_workers SET current_job_id = 'secret-job'`);
    await model.sync();
    const ada = await console_.signIn('ada');
    const { jobs, cursor } = await ada.json<{ jobs: { lastSeq: number }[]; cursor: number }>('/api/jobs');
    expect(cursor).toBe(jobs[0]!.lastSeq);
    expect(cursor).toBeLessThan(model.cursor);
    expect(await ada.json('/api/workers')).toMatchObject({ workers: [{ id: 'w1', repos: ['acme/widgets'], currentJobId: null }] });
    expect(await ada.json('/api/repos')).toEqual({
      repos: [{ repo: 'acme/widgets', workers: 1, alive: 1, busy: 0, permission: 'write', registration: { orgId: String(acme.id), status: 'ready', defaultBranch: 'main', ceilingUsd: null } }],
    });
    expect(await ada.json('/api/health')).toEqual({ ok: true, queue: true });
    await link.deregister('w1');
  });

  it('names the org a repo is registered to, to those who may see the repo and nobody else', async () => {
    const registeredTo = (repos: { repo: string; registration?: { orgId: string } }[]) => repos.flatMap((r) => (r.registration ? [`${r.repo} ${r.registration.orgId}`] : []));
    const seenBy = async (login: string) => registeredTo((await (await console_.signIn(login)).json<{ repos: { repo: string }[] }>('/api/repos')).repos);
    const theirs = [`acme/widgets ${acme.id}`];
    expect(await seenBy('ada')).toEqual(theirs);
    expect(await seenBy('rita')).toEqual(theirs);
    expect(await seenBy('olaf')).toEqual([]);
    expect(await seenBy('gus')).toEqual([]);
    expect(registeredTo(((await (await console_.operator('/api/repos')).json()) as { repos: { repo: string }[] }).repos)).toEqual(theirs);
  });

  it('counts goal-type stats over the jobs the caller may see and no others', async () => {
    const statsFor = (browser: Browser) => browser.json<{ jobs: number; types: { goalType: string; runs: number }[] }>('/api/stats/goal-types?window=all');
    const oneJob = { jobs: 1, types: [{ goalType: 'implement', runs: 3 }, { goalType: 'feature', runs: 1 }] };
    expect(await statsFor(await console_.signIn('ada'))).toMatchObject(oneJob);
    expect(await statsFor(await console_.signIn('gus'))).toMatchObject(oneJob);
    expect(await statsFor(await console_.signIn('olaf'))).toEqual({ window: 'all', jobs: 0, types: [] });
    const all = await (await console_.operator('/api/stats/goal-types?window=all')).json();
    expect(all).toMatchObject({ jobs: 3, types: [{ runs: 9 }, { runs: 3 }] });
  });

  it('serves a reader the artifacts of a job they can see, and never another job\'s through it', async () => {
    const { model, pool } = console_;
    const report = { artifact: { kind: 'files', files: [{ path: 'notes.md', content: 'ours alone' }] }, proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: [], learned: '' };
    for (const id of ['widget-job', 'secret-job']) await new PgEventStore(pool).append({ type: 'emitted', at: 2, goalId: `${id}.1`, report: report as never });
    await model.sync();
    const rita = await console_.signIn('rita');
    const body = (job: string, goal: string) => rita.request(`/api/jobs/${job}/artifacts/body?goalId=${goal}&path=notes.md`);
    expect(await (await body('widget-job', 'widget-job.1')).json()).toMatchObject({ text: 'ours alone' });
    expect(await rita.json('/api/jobs/widget-job/artifacts')).toMatchObject({ emissions: { total: expect.any(Number) } });
    expect((await body('widget-job', 'secret-job.1')).status).toBe(404);
    expect((await body('secret-job', 'secret-job.1')).status).toBe(404);
  });

  it('acts on a removed member within the windows, without any webhook', async () => {
    const { github, advance } = console_;
    const ada = await console_.signIn('ada');
    expect(await listed(ada)).toEqual(['widget-job']);
    github.removeMember(github.user('ada'), acme);

    advance(6 * MINUTE);
    // Past the mutation window: a change is checked with GitHub first, and refused.
    expect((await post(ada, '/api/jobs', { ...commission, repo: 'acme/widgets' })).status).toBe(404);
    expect(await listed(ada)).toEqual([]);
  });

  it('serves reads from the cache for an hour, checking again behind them', async () => {
    const { github, advance } = console_;
    const ada = await console_.signIn('ada');
    await listed(ada);
    github.removeMember(github.user('ada'), acme);
    expect(await listed(ada)).toEqual(['widget-job']);

    advance(6 * MINUTE);
    await listed(ada); // Answered from the cache; starts the check that finds the removal.
    await expect.poll(() => listed(ada)).toEqual([]);
  });

  it('grants nothing on an old answer when GitHub is unreachable', async () => {
    const { github, advance } = console_;
    const ada = await console_.signIn('ada');
    await listed(ada);
    github.down = true;
    advance(6 * MINUTE);
    expect((await ada.request('/api/jobs')).status).toBe(200);
    expect((await post(ada, '/api/jobs', { ...commission, repo: 'acme/widgets' })).status).toBe(503);
    advance(60 * MINUTE);
    expect((await ada.request('/api/jobs')).status).toBe(503);
  });

  it('closes everything an installation opened when it is suspended or uninstalled', async () => {
    const { github, advance } = console_;
    const ada = await console_.signIn('ada');
    await listed(ada);
    github.suspend(acmeInstall);
    advance(6 * MINUTE);
    expect((await post(ada, '/api/jobs', { ...commission, repo: 'acme/widgets' })).status).toBe(404);
    expect(await listed(ada)).toEqual([]);

    github.suspend(acmeInstall, false);
    advance(6 * MINUTE);
    expect((await post(ada, '/api/jobs', { ...commission, repo: 'acme/widgets' })).status).toBe(201);

    github.uninstall(acmeInstall);
    advance(6 * MINUTE);
    expect((await post(ada, '/api/jobs', { ...commission, repo: 'acme/widgets' })).status).toBe(404);
    expect((await (await console_.operator('/api/orgs')).json()) as unknown).toMatchObject({
      orgs: [{ login: 'acme', status: 'uninstalled' }, { login: 'globex', status: 'active' }],
    });
  });

  it('reads every page of a large installation', async () => {
    const { github } = console_;
    const big = github.org('bigcorp');
    const names = Array.from({ length: 730 }, (_, i) => `repo-${i}`);
    github.install(big, names);
    for (const n of names) github.allow(github.user('bea'), `bigcorp/${n}`, 'pull');
    const bea = await console_.signIn('bea');
    await console_.job('last-repo', 'bigcorp/repo-729', String(big.id));
    expect(await listed(bea)).toEqual(['last-repo']);
  });

  it('offers routes rules for org admins, members, and factory admins', async () => {
    const { github, identity } = console_;
    github.setRole(github.user('olaf'), acme, 'admin');
    const app = new Hono<ApiEnv>();
    app.use('*', authenticate(identifier({ token: TOKEN, identity }), identity));
    app.get('/factory', async (c) => c.json(await requireFactoryAdmin(c).then(() => 'ok')));
    app.get('/orgs/:id', async (c) => c.json((await requireOrgMember(c, c.req.param('id')))?.role ?? null));
    app.get('/orgs/:id/admin', async (c) => c.json((await requireOrgAdmin(c, c.req.param('id')))?.role ?? null));
    app.get('/repo-admin', async (c) => c.json((await requireRepoPermission(c, 'acme/misc', 'admin'))?.orgId ?? null));

    const answers = async (headers: Record<string, string>) => {
      const paths = ['/factory', `/orgs/${acme.id}`, `/orgs/${acme.id}/admin`, `/orgs/${globex.id}`, '/repo-admin'];
      return Promise.all(paths.map(async (p) => (await app.request(p, { headers })).status));
    };
    const as = async (login: string) => answers({ cookie: `__Host-corellia-session=${(await console_.signIn(login)).sessionCookie}` });
    expect(await as('olaf')).toEqual([403, 200, 200, 404, 200]);
    expect(await as('ada')).toEqual([403, 200, 403, 404, 404]);
    expect(await as('sid')).toEqual([403, 404, 404, 404, 404]);
    expect(await answers({ authorization: `Bearer ${TOKEN}` })).toEqual([200, 200, 200, 200, 200]);
    expect(await answers({})).toEqual([401, 401, 401, 401, 401]);
  });

  describe('live streams', () => {
    /** Reads a stream to its end, or until `stop` says it has seen enough. */
    async function follow(res: Response, stop: (text: string) => boolean = () => false): Promise<{ text: string; closed: boolean }> {
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return { text, closed: true };
        text += decoder.decode(value, { stream: true });
        if (stop(text)) {
          await reader.cancel();
          return { text, closed: false };
        }
      }
    }

    it('sends the dashboard only what the caller may see, live updates included', async () => {
      const ada = await console_.signIn('ada');
      const res = await ada.request('/api/stream');
      const seen = follow(res, (t) => t.includes('event: job'));
      await console_.queue.cancel('secret-job');
      await console_.queue.cancel('ledger-job');
      await console_.queue.cancel('operator-job');
      await console_.model.sync();
      await console_.queue.cancel('widget-job');
      await console_.model.sync();
      const { text } = await seen;
      expect(text).toContain('widget-job');
      for (const other of ['secret-job', 'ledger-job', 'operator-job', 'acme/secret', 'globex']) expect(text).not.toContain(other);
    });

    it('drops an org from an open dashboard once access to it is gone', async () => {
      const { github } = console_;
      github.allow(github.user('ada'), 'globex/ledger', 'pull');
      const ada = await console_.signIn('ada');
      const res = await ada.request('/api/stream');
      const seen = follow(res, (t) => (t.match(/event: snapshot/g) ?? []).length === 2);
      github.removeMember(github.user('ada'), acme);
      await console_.identity.access.expireOrg(String(acme.id));
      const { text } = await seen;
      const [, first, second] = text.split('event: snapshot');
      expect(first).toContain('widget-job');
      expect(second).toContain('ledger-job');
      expect(second).not.toContain('widget-job');
    });

    it('closes a job stream when the caller loses the repo', async () => {
      const { github } = console_;
      const ada = await console_.signIn('ada');
      const res = await ada.request('/api/jobs/widget-job/stream');
      const end = follow(res);
      github.removeMember(github.user('ada'), acme);
      await console_.identity.access.expireOrg(String(acme.id));
      expect((await end).closed).toBe(true);
      expect((await ada.request('/api/jobs/widget-job/stream')).status).toBe(404);
    });

    it('closes streams when the session ends or access can no longer be confirmed', async () => {
      const ada = await console_.signIn('ada');
      const signedOut = follow(await ada.request('/api/stream'));
      const elsewhere = await console_.signIn('ada');
      const unverifiable = await elsewhere.request('/api/jobs/widget-job/stream');
      await post(ada, '/api/auth/logout');
      expect((await signedOut).closed).toBe(true);

      console_.github.down = true;
      console_.advance(61 * MINUTE);
      expect((await follow(unverifiable)).closed).toBe(true);
    });
  });
});
