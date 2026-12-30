/**
 * A repo is GitHub's id, not its name (ADR-054): what happens when one org's repo
 * gives its name up and another repo of the same org takes it.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DB_URL, openConsole, type Browser, type ConsoleHarness } from './console-harness.js';

const NAME = 'acme/secret';

describe.skipIf(!DB_URL)('a name that passes to another repo', () => {
  let console_: ConsoleHarness;
  let acme: string;
  let installation: number;
  let ada: Browser;
  let bob: Browser;

  beforeEach(async () => {
    console_ = await openConsole('repoidentity');
    const { github, signIn, ready } = console_;
    const org = github.org('acme');
    acme = String(org.id);
    installation = github.install(org, ['secret', 'other']);
    github.setRole(github.user('ada'), org, 'admin');
    for (const [login, name] of [['ada', 'secret'], ['ada', 'other'], ['bob', 'other']] as const) github.allow(github.user(login), `acme/${name}`, 'admin');
    await ready(NAME);
    ada = await signIn('ada');
    bob = await signIn('bob');
  });
  afterEach(async () => {
    await console_.close();
  });

  /** The old repo is renamed out of the App's reach, and a new one is created under its name. */
  const passName = async (): Promise<void> => {
    const { github, identity, advance } = console_;
    advance(1000);
    github.rename({ [NAME]: 'acme/gone' });
    github.select(installation, ['acme/other']);
    await identity.repos.sync(acme);
    github.repo(NAME);
    github.select(installation, ['acme/other', NAME]);
    github.allow(github.user('ada'), NAME, 'admin');
    github.allow(github.user('bob'), NAME, 'pull');
    advance(61 * 60_000);
  };

  it('shows its new readers nothing of the old one', async () => {
    await console_.job('old-job', NAME, acme, { withEvents: true });
    const paths = ['/api/jobs/old-job', '/api/jobs/old-job/events', '/api/jobs/old-job/events/1', '/api/jobs/old-job/artifacts', '/api/jobs/old-job/stream'];
    for (const path of paths) expect((await bob.request(path)).status, path).toBe(404);
    await passName();
    for (const path of paths) expect((await bob.request(path)).status, path).toBe(404);
    expect(await bob.json('/api/jobs')).toMatchObject({ jobs: [] });
    expect((await bob.json<{ repos: unknown[] }>('/api/repos')).repos).toEqual([]);

    // Those who could read the old repo still can, once the App covers it again.
    console_.github.select(installation, ['acme/other', 'acme/gone', NAME]);
    console_.advance(61 * 60_000);
    expect((await ada.request('/api/jobs/old-job')).status).toBe(200);
    expect((await bob.request('/api/jobs/old-job')).status).toBe(404);
  });

  it("runs none of the old one's jobs on the new one, and says why", async () => {
    const { queue, link, job, pool } = console_;
    for (const id of ['queued-job', 'parked-job']) await job(id, NAME, acme);
    await pool.query(`UPDATE corellia_jobs SET state = 'parked', brief = '{"question":"q","options":[],"deadline":1}' WHERE id = 'parked-job'`);
    await passName();
    await link.register({ id: 'w1', repos: [NAME], host: 'b' });
    expect(await link.claim('w1', [NAME])).toBeNull();

    expect((await ada.request('/api/repos', { method: 'POST', body: { repo: NAME } })).status).toBe(200);
    expect(await link.claim('w1', [NAME])).toBeNull();
    for (const id of ['queued-job', 'parked-job']) {
      expect(await queue.get(id)).toMatchObject({ state: 'blocked', brief: null, detail: expect.stringMatching(/acme\/secret is now another repo on GitHub/) as string });
    }
    const commissioned = await ada.request('/api/jobs', { method: 'POST', body: { title: 'A task', repo: NAME, description: 'd' } });
    expect(commissioned.status, await commissioned.clone().text()).toBe(201);
    const { job: fresh } = (await commissioned.json()) as { job: { jobId: string } };
    expect(await link.claim('w1', [NAME])).toMatchObject({ job: { id: fresh.jobId, repoId: String(console_.github.repo(NAME).id) } });
  });

  it("keeps the old one's proposals from the new one, and with the old one through a rename", async () => {
    const { github, signals, proposals, queue, advance, identity } = console_;
    github.repos.merge(NAME, 'README.md');
    github.repos.openIssue(NAME, 1, 'Leak', 'The plan is out.', 'corellia');
    await signals.poll();
    const [filed] = await proposals.list();
    const path = `/api/proposals/${filed!.proposal.id}`;
    expect(filed).toMatchObject({ state: 'open', proposal: { repo: NAME, repoId: String(github.repo(NAME).id) } });
    expect((await bob.request(path)).status).toBe(404);

    advance(1000);
    github.rename({ [NAME]: 'acme/renamed' });
    github.repo(NAME);
    github.select(installation, ['acme/other', 'acme/renamed', NAME]);
    github.allow(github.user('bob'), NAME, 'admin');
    await identity.repos.sync(acme);
    advance(61 * 60_000);
    expect((await bob.request(path)).status).toBe(404);
    expect(await bob.json('/api/proposals')).toEqual({ proposals: [] });

    expect((await ada.request(`${path}/accept`, { method: 'POST', body: { revision: 1 } })).status).toBe(200);
    expect(await queue.list()).toMatchObject([{ repo: 'acme/renamed', repoId: filed!.proposal.repoId, commissionedBy: 'ada', commissionedById: String(github.user('ada').id) }]);
  });

  it('leaves a job whose repo was never told apart to the operator', async () => {
    await console_.job('old-job', NAME, acme, { withEvents: true });
    await console_.pool.query(`UPDATE corellia_jobs SET repo_id = NULL, updated_at = updated_at + 1`);
    await console_.model.sync();
    expect((await ada.request('/api/jobs/old-job')).status).toBe(404);
    expect((await console_.operator('/api/jobs/old-job')).status).toBe(200);
    await console_.link.register({ id: 'w1', repos: [NAME], host: 'b' });
    expect(await console_.link.claim('w1', [NAME])).toBeNull();
  });
});
