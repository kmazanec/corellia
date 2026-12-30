/** The repo registry, kept honest with GitHub: enabling, configuring, renames, and lost access. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ANY_REPO, PgEventStore } from '../src/factory.js';
import { DB_URL, openConsole, type Browser, type ConsoleHarness } from './console-harness.js';

interface Repo {
  slug: string;
  status: string;
  defaultBranch: string;
  declaredScripts: Record<string, string>;
}

describe.skipIf(!DB_URL)('the repo registry', () => {
  let console_: ConsoleHarness;
  let acme: string;
  let installation: number;
  let ada: Browser;

  beforeEach(async () => {
    console_ = await openConsole('registry');
    const { github, signIn } = console_;
    const org = github.org('acme');
    acme = String(org.id);
    installation = github.install(org, ['widgets', 'gadgets', 'misc']);
    for (const name of ['widgets', 'gadgets']) github.allow(github.user('ada'), `acme/${name}`, 'admin');
    github.allow(github.user('ada'), 'acme/misc', 'pull');
    github.setRole(github.user('ada'), org, 'admin');
    ada = await signIn('ada');
  });
  afterEach(async () => {
    await console_.close();
  });

  const send = (method: string, path: string, body?: unknown) => ada.request(path, { method, ...(body === undefined ? {} : { body }) });
  const enable = (repo: string) => send('POST', '/api/repos', { repo });
  const repoIn = async (res: Response) => {
    expect(res.status, await res.clone().text()).toBe(200);
    return ((await res.json()) as { repo: Repo }).repo;
  };
  const statuses = async () => Object.fromEntries((await console_.identity.repos.list()).map((r) => [r.slug, r.status]));
  const changes = async () =>
    (await new PgEventStore(console_.pool).list()).flatMap((e) => (e.type === 'repo-status-changed' ? [`${e.repo} ${e.status} by ${e.actor}`] : []));
  /** A sync that starts strictly after every change made so far. */
  const syncLater = async () => {
    console_.advance(1000);
    await console_.identity.sync();
  };

  it('enables a repo the App covers, and lists it everywhere before any worker serves it', async () => {
    console_.github.repo('acme/widgets').default_branch = 'trunk';
    expect(await ada.json('/api/repos/available')).toEqual({
      repos: [
        { repo: 'acme/gadgets', orgId: acme, permission: 'admin' },
        { repo: 'acme/misc', orgId: acme, permission: 'read' },
        { repo: 'acme/widgets', orgId: acme, permission: 'admin' },
      ],
    });
    expect(await repoIn(await enable('ACME/widgets'))).toMatchObject({
      slug: 'acme/widgets', orgId: acme, status: 'ready', enabledBy: 'ada', defaultBranch: 'trunk', stack: { language: 'TypeScript' }, stackWarning: null, declaredScripts: {},
    });
    expect(await ada.json('/api/repos')).toEqual({
      repos: [{ repo: 'acme/widgets', workers: 0, alive: 0, busy: 0, permission: 'admin', registration: { orgId: acme, status: 'ready', defaultBranch: 'trunk', ceilingUsd: null } }],
    });
    expect((await ada.json<{ repos: { repo: string }[] }>('/api/repos/available')).repos.map((r) => r.repo)).toEqual(['acme/gadgets', 'acme/misc']);
    expect(await changes()).toEqual(['acme/widgets enabled by ada']);
  });

  it('warns about a repo the workers cannot build, without refusing it', async () => {
    console_.github.repo('acme/widgets').language = 'Rust';
    expect(await repoIn(await enable('acme/widgets'))).toMatchObject({ status: 'ready', stackWarning: expect.stringMatching(/mostly Rust.*Node only/) });
  });

  it('refuses a repo the installation does not cover, and says so when GitHub cannot be asked', async () => {
    const { github, operator } = console_;
    const byScript = (repo: string) => operator('/api/repos', { method: 'POST', body: { repo } });
    for (const repo of ['acme/unknown', 'initech/tps', 'acme/widgets/../misc', 'widgets']) expect((await byScript(repo)).status, repo).toBe(422);
    github.onAnswer = (path) => {
      if (path.endsWith('/access_tokens')) throw new TypeError('fetch failed');
    };
    expect((await enable('acme/widgets')).status).toBe(503);
    expect(await statuses()).toEqual({});
  });

  it('keeps settings through a disable, and announces only real changes', async () => {
    await enable('acme/widgets');
    await enable('acme/widgets');
    await send('PATCH', '/api/repos/acme/widgets', { declaredScripts: { test: 'npm-script:test' } });
    expect(await repoIn(await send('POST', '/api/repos/acme/widgets/disable'))).toMatchObject({ status: 'disabled' });
    await send('POST', '/api/repos/acme/widgets/disable');
    expect(await repoIn(await enable('acme/widgets'))).toMatchObject({ status: 'ready', declaredScripts: { test: 'npm-script:test' } });
    expect(await changes()).toEqual(['acme/widgets enabled by ada', 'acme/widgets disabled by ada', 'acme/widgets enabled by ada']);
  });

  it('survives several people enabling the same repo at once', async () => {
    const { github, identity } = console_;
    const org = (await identity.installations.covering('acme/widgets'))!;
    // Everyone has GitHub's answer in hand before anyone writes.
    let waiting = 0;
    let release = (): void => {};
    const allHere = new Promise<void>((resolve) => (release = resolve));
    github.onAnswer = (path) => {
      if (path !== '/installation/repositories') return;
      if (++waiting === 6) release();
      return allHere;
    };
    const repos = await Promise.all(Array.from({ length: 6 }, (_, i) => identity.repos.enable(org, 'acme/widgets', `person-${i}`)));
    expect(repos.map((r) => r?.status)).toEqual(Array(6).fill('ready'));
    expect(await changes()).toHaveLength(1);
  });

  it('takes only settings the factory would accept', async () => {
    await enable('acme/widgets');
    const capture = { kind: 'drive-endpoint', startScript: 'serve', port: 3000, method: 'GET', path: '/health', outputPath: 'out/health.txt' };
    const patch = (body: unknown) => send('PATCH', '/api/repos/acme/widgets', body);
    const refused: [unknown, number][] = [
      [{ declaredScripts: { test: 'npm test && curl evil.example' } }, 400],
      [{ declaredScripts: { test: '../outside.sh' } }, 400],
      [{ declaredScripts: { 'rm -rf': 'make:clean' } }, 400],
      [{ declaredScripts: { test: ['npm-script:test'] } }, 400],
      [{ declaredCaptures: { health: capture } }, 422], // Names a script that is not declared.
      [{ declaredScripts: { serve: 'npm-script:serve' }, declaredCaptures: { health: { ...capture, path: '@evil.example/' } } }, 400],
      [{ declaredScripts: { serve: 'npm-script:serve' }, declaredCaptures: { health: { ...capture, outputPath: '../../etc/cron.d/x' } } }, 422],
      [{ declaredScripts: { serve: 'npm-script:serve' }, declaredCaptures: { health: { ...capture, command: 'sh' } } }, 400],
      ...['--upload-pack=x', 'a..b', 'a b', '/a', 'a/', 'a.lock', 'a@{1}', ''].map((defaultBranch): [unknown, number] => [{ defaultBranch }, 400]),
      [{ ceilingUsd: 0 }, 400],
      [{ followPullRequests: null }, 400],
      [{ status: 'ready' }, 400],
      [{ orgId: '1' }, 400],
    ];
    for (const [body, status] of refused) expect((await patch(body)).status, JSON.stringify(body)).toBe(status);

    const good = { declaredScripts: { serve: 'npm-script:serve' }, declaredCaptures: { health: capture }, defaultBranch: 'release/2.x', ceilingUsd: 12.5, followPullRequests: false };
    expect(await repoIn(await patch(good))).toMatchObject({ ...good, defaultBranchPinned: true, configuredBy: 'ada' });
    // A capture may not be left behind without its script.
    expect((await patch({ declaredScripts: {} })).status).toBe(422);
    expect(await console_.identity.repos.settings('acme/widgets')).toMatchObject(good);
  });

  it("follows GitHub's default branch unless an admin chose one", async () => {
    const { github } = console_;
    await enable('acme/widgets');
    await enable('acme/gadgets');
    await send('PATCH', '/api/repos/acme/gadgets', { defaultBranch: 'develop' });
    for (const name of ['widgets', 'gadgets']) github.repo(`acme/${name}`).default_branch = 'trunk';
    await syncLater();
    const branches = async () => Object.fromEntries((await console_.identity.repos.list()).map((r) => [r.slug, r.defaultBranch]));
    expect(await branches()).toEqual({ 'acme/gadgets': 'develop', 'acme/widgets': 'trunk' });
    expect(await repoIn(await send('PATCH', '/api/repos/acme/gadgets', { defaultBranch: null }))).toMatchObject({ defaultBranch: 'trunk', defaultBranchPinned: false });
  });

  it('carries jobs, envelopes, and settings through renames, even when repos trade names', async () => {
    const { github, job, link, pool, queue } = console_;
    await job('pinned-job', 'acme/widgets', null);
    for (const name of ['widgets', 'gadgets']) {
      await enable(`acme/${name}`);
      await send('PATCH', `/api/repos/acme/${name}`, { declaredScripts: { [name]: `make:${name}` } });
      await job(`${name}-job`, `acme/${name}`, acme);
    }
    await job('operator-job', 'acme/widgets', null);
    await link.setEnvelope('acme/widgets', { limitUsd: 20, periodMs: null });
    github.rename({ 'acme/widgets': 'acme/gadgets', 'acme/gadgets': 'acme/widgets' });
    await syncLater();

    const scripts = Object.fromEntries((await console_.identity.repos.list()).map((r) => [r.slug, Object.keys(r.declaredScripts)]));
    expect(scripts).toEqual({ 'acme/gadgets': ['widgets'], 'acme/widgets': ['gadgets'] });
    const repoOf = async (id: string) => (await queue.get(id))?.repo;
    expect(await repoOf('widgets-job')).toBe('acme/gadgets');
    expect(await repoOf('gadgets-job')).toBe('acme/widgets');
    expect(await repoOf('operator-job')).toBe('acme/gadgets');
    expect(await repoOf('pinned-job')).toBe('acme/widgets'); // Queued for a checkout, before anybody registered the repo.
    expect((await pool.query('SELECT repo, limit_usd FROM corellia_envelope')).rows).toEqual([{ repo: 'acme/gadgets', limit_usd: 20 }]);
  });

  it('reads GitHub again when a repo changed here while it was reading', async () => {
    const { github, identity } = console_;
    for (const name of ['widgets', 'gadgets']) await enable(`acme/${name}`);
    github.rename({ 'acme/widgets': 'acme/gadgets', 'acme/gadgets': 'acme/sprockets' });
    github.onAnswer = async (path) => {
      if (path !== '/installation/repositories') return;
      github.onAnswer = null;
      console_.advance(1000);
      await identity.repos.configure('acme/gadgets', { ceilingUsd: 7 }, 'ada');
    };
    await syncLater();
    expect((await identity.repos.list()).map((r) => [r.slug, r.ceilingUsd])).toEqual([['acme/gadgets', null], ['acme/sprockets', 7]]);

    // Access that came back while it was reading is not taken away on the old answer.
    github.select(installation, ['acme/sprockets']);
    github.onAnswer = async (path) => {
      if (!path.endsWith('/access_tokens')) return;
      github.onAnswer = null;
      github.select(installation, ['acme/gadgets', 'acme/sprockets']);
      console_.advance(1000);
      await enable('acme/gadgets');
    };
    await syncLater();
    expect(await statuses()).toEqual({ 'acme/gadgets': 'ready', 'acme/sprockets': 'ready' });
  });

  it('stops at once when access is lost, and starts again only when an admin says so', async () => {
    const { github } = console_;
    await enable('acme/widgets');
    await enable('acme/gadgets');
    await send('POST', '/api/repos/acme/gadgets/disable');
    github.select(installation, ['acme/misc']);
    await syncLater();
    expect(await statuses()).toEqual({ 'acme/gadgets': 'disabled', 'acme/widgets': 'revoked' });
    expect((await changes()).at(-1)).toBe('acme/widgets revoked by GitHub');

    github.select(installation, ['acme/widgets', 'acme/gadgets']);
    await syncLater();
    expect(await statuses()).toMatchObject({ 'acme/widgets': 'revoked' });
    await enable('acme/widgets');
    expect(await statuses()).toMatchObject({ 'acme/widgets': 'ready' });

    github.suspend(installation);
    await syncLater();
    expect(await statuses()).toMatchObject({ 'acme/widgets': 'revoked' });
  });

  it('changes nothing while GitHub cannot be asked', async () => {
    await enable('acme/widgets');
    console_.github.onAnswer = (path) => {
      if (path.endsWith('/access_tokens')) throw new TypeError('fetch failed');
    };
    console_.advance(1000);
    await expect(console_.identity.sync()).rejects.toThrow(/GitHub could not be asked/);
    expect(await statuses()).toEqual({ 'acme/widgets': 'ready' });
  });

  it("does not let a new repo inherit an old one's name and what it may run", async () => {
    const { github } = console_;
    await enable('acme/widgets');
    await send('PATCH', '/api/repos/acme/widgets', { declaredScripts: { deploy: 'make:deploy' } });
    // The old repo is renamed, and someone creates another under its name.
    github.rename({ 'acme/widgets': 'acme/widgets-old', 'acme/misc': 'acme/widgets' });
    github.allow(github.user('ada'), 'acme/widgets', 'admin');
    await console_.identity.access.expireOrg(acme);
    console_.advance(1000);
    expect(await repoIn(await enable('acme/widgets'))).toMatchObject({ declaredScripts: {} });
    expect(await repoIn(await ada.request('/api/repos/acme/widgets-old'))).toMatchObject({ declaredScripts: { deploy: 'make:deploy' } });

    // One that is gone for good leaves its name, and nothing else, to its successor.
    github.select(installation, ['acme/widgets-old']);
    await syncLater();
    github.rename({ 'acme/widgets-old': 'acme/widgets', 'acme/widgets': 'acme/elsewhere' });
    await syncLater();
    expect(await console_.identity.repos.list()).toMatchObject([{ slug: 'acme/widgets', declaredScripts: { deploy: 'make:deploy' }, status: 'ready' }]);
  });

  it('hears of a rename or a removal from GitHub without waiting for the next pass', async () => {
    const { github, app } = console_;
    await enable('acme/widgets');
    await enable('acme/gadgets');
    const org = { id: Number(acme), login: 'acme' };
    const deliver = async (event: string, payload: unknown) => {
      console_.advance(1000);
      const body = JSON.stringify(payload);
      expect((await app.request('/api/github/webhook', { method: 'POST', body, headers: github.sign(event, body) })).status).toBe(204);
    };
    github.rename({ 'acme/widgets': 'acme/sprockets' });
    await deliver('repository', { action: 'renamed', organization: org, repository: { owner: org }, installation: { id: installation } });
    expect(await statuses()).toEqual({ 'acme/gadgets': 'ready', 'acme/sprockets': 'ready' });

    github.select(installation, ['acme/gadgets']);
    await deliver('installation_repositories', { action: 'removed', installation: { id: installation, account: org } });
    expect(await statuses()).toEqual({ 'acme/gadgets': 'ready', 'acme/sprockets': 'revoked' });

    github.uninstall(installation);
    await deliver('installation', { action: 'deleted', installation: { id: installation, account: org } });
    expect(await statuses()).toEqual({ 'acme/gadgets': 'revoked', 'acme/sprockets': 'revoked' });
  });

  it('shows a worker that takes any repo as serving each registered one', async () => {
    await console_.link.register({ id: 'any', repos: [ANY_REPO], host: 'box' });
    await enable('acme/widgets');
    expect(await ada.json('/api/workers')).toMatchObject({ workers: [{ id: 'any', repos: ['acme/widgets'] }] });
    expect(await ada.json('/api/repos')).toMatchObject({ repos: [{ repo: 'acme/widgets', workers: 1, alive: 1 }] });
    expect(await (await console_.operator('/api/repos')).text()).not.toContain('"*"');
  });

  it('answers a sync with the repo under its new name', async () => {
    await enable('acme/widgets');
    console_.github.rename({ 'acme/widgets': 'acme/sprockets' });
    console_.advance(1000);
    expect(await repoIn(await send('POST', '/api/repos/acme/widgets/sync'))).toMatchObject({ slug: 'acme/sprockets' });
  });
});
