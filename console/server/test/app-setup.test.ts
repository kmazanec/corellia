/** Creating the GitHub App and becoming factory admin: only the holder of the host's token can do either. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../src/api/app.js';
import { MemoryEventSource } from '../src/events/event-source.js';
import { appFromEnv } from '../src/identity/app-registry.js';
import { openIdentity } from '../src/identity/identity.js';
import { ReadModel } from '../src/read-model/read-model.js';
import { DB_URL, MINUTE, openConsole, ORIGIN, SECRET_KEY, TOKEN, type Browser, type ConsoleHarness } from './console-harness.js';
import { APP } from './fake-github.js';

const auth = { authorization: `Bearer ${TOKEN}` };

const ENV = {
  GITHUB_APP_ID: APP.appId,
  GITHUB_APP_SLUG: APP.slug,
  GITHUB_APP_CLIENT_ID: APP.clientId,
  GITHUB_APP_CLIENT_SECRET: APP.clientSecret,
  GITHUB_APP_PRIVATE_KEY: APP.privateKey.replaceAll('\n', '\\n'),
  GITHUB_APP_WEBHOOK_SECRET: APP.webhookSecret!,
};

describe('an App provisioned by the host', () => {
  it('is read from the environment, with the key\'s line breaks restored', () => {
    expect(appFromEnv(ENV)).toEqual(APP);
    expect(appFromEnv({})).toBeNull();
    expect(() => appFromEnv({ ...ENV, GITHUB_APP_CLIENT_SECRET: '' })).toThrow(/GITHUB_APP_CLIENT_SECRET/);
  });
});

describe('a console with no database or sealing key', () => {
  it('admits the operator token only, and says so', async () => {
    const app = createApp({ model: new ReadModel(new MemoryEventSource()), token: TOKEN });
    const me = async (headers = {}) => (await app.request('/api/me', { headers })).json();
    expect(await me()).toEqual({ mode: 'bearer', viewer: null, signInUrl: null, installUrl: null, canCreateApp: false });
    expect(await me(auth)).toMatchObject({ viewer: { kind: 'machine', user: null, factoryAdmin: true, orgs: [] } });
    expect((await app.request('/api/me', { headers: { authorization: 'Bearer no' } })).status).toBe(401);
    expect((await app.request('/api/auth/login')).status).toBe(404);
    expect((await app.request('/api/github/webhook', { method: 'POST', body: '{}' })).status).toBe(404);
    const setup = await app.request('/api/setup/github-app', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
    expect(setup.status).toBe(503);
  });
});

describe.skipIf(!DB_URL)('setting up the deployment', () => {
  let console_: ConsoleHarness;

  beforeEach(async () => {
    console_ = await openConsole('setup', { envApp: null });
  });
  afterEach(async () => {
    await console_.close();
  });

  const begin = (browser: Browser, headers: Record<string, string> = auth, body: unknown = {}) =>
    browser.request('/api/setup/github-app', { method: 'POST', headers, body });

  /** The person confirms on GitHub, which sends the browser back with a code. */
  const confirm = (action: string) => {
    console_.github.manifestCodes.add('manifest-code');
    return `/api/setup/github-app/callback?code=manifest-code&state=${new URL(action).searchParams.get('state')}`;
  };

  const createdApp = async (browser: Browser) => {
    const { action } = (await (await begin(browser)).json()) as { action: string };
    return browser.request(confirm(action));
  };

  const isAdmin = async (browser: Browser) => (await browser.json<{ viewer: { factoryAdmin: boolean } }>('/api/me')).viewer.factoryAdmin;

  it('refuses an anonymous visitor who finds the console first', async () => {
    const visitor = console_.browser();
    expect(await visitor.json('/api/me')).toMatchObject({ mode: 'bearer', viewer: null, canCreateApp: true });
    expect((await begin(visitor, {})).status).toBe(401);
    expect((await begin(visitor, { authorization: 'Bearer guess' })).status).toBe(401);
    expect((await visitor.request('/api/setup/claim', { method: 'POST' })).status).toBe(401);

    // Nor can they finish what they never began, even with a real code from an App of their own.
    console_.github.manifestCodes.add('their-own-code');
    const res = await visitor.request('/api/setup/github-app/callback?code=their-own-code&state=anything');
    expect(res.headers.get('location')).toBe('/?setup=expired');
    expect((await console_.pool.query('SELECT 1 FROM corellia_github_app')).rows).toHaveLength(0);
  });

  it('asks GitHub for the least it needs, at this console\'s address', async () => {
    const { action, manifest } = (await (await begin(console_.browser(), auth, { organization: 'acme-inc' })).json()) as { action: string; manifest: string };
    expect(action).toMatch(/^https:\/\/github\.com\/organizations\/acme-inc\/settings\/apps\/new\?state=[\w-]{43}$/);
    expect(JSON.parse(manifest)).toMatchObject({
      name: 'corellia-corellia-test',
      public: true,
      redirect_url: `${ORIGIN}/api/setup/github-app/callback`,
      callback_urls: [`${ORIGIN}/api/auth/callback`],
      setup_url: `${ORIGIN}/api/github/setup`,
      hook_attributes: { url: `${ORIGIN}/api/github/webhook`, active: true },
      default_events: [
        'organization',
        'repository',
        'push',
        'check_suite',
        'status',
        'issues',
        'issue_comment',
        'pull_request',
        'pull_request_review',
        'pull_request_review_comment',
      ],
      default_permissions: {
        contents: 'write',
        pull_requests: 'write',
        metadata: 'read',
        checks: 'read',
        actions: 'read',
        statuses: 'read',
        issues: 'read',
        members: 'read',
      },
    });
    expect((await begin(console_.browser(), auth, { organization: '../../evil' })).status).toBe(400);
  });

  it('creates the App and makes its creator the factory admin, in one pass', async () => {
    const browser = console_.browser();
    const created = await createdApp(browser);
    expect(created.headers.get('location')).toBe('/api/auth/login');
    await console_.signIn('keith', browser);
    expect(await isAdmin(browser)).toBe(true);
    expect(await browser.json('/api/me')).toMatchObject({ mode: 'github', canCreateApp: false });

    // The next person to sign in is nobody special.
    expect(await isAdmin(await console_.signIn('ada'))).toBe(false);
    // The claim is spent: another account signing in from the same browser gets nothing from it.
    expect(await isAdmin(await console_.signIn('ada', browser))).toBe(false);
  });

  it('keeps the first App: a second creation is refused, including one already under way', async () => {
    const [first, second] = [console_.browser(), console_.browser()];
    const { action } = (await (await begin(second)).json()) as { action: string };
    await createdApp(first);
    expect((await second.request(confirm(action))).headers.get('location')).toBe('/?setup=taken');
    expect((await begin(first)).status).toBe(409);
  });

  it('stores the App sealed, and never says its secrets', async () => {
    const browser = console_.browser();
    await createdApp(browser);
    await console_.signIn('keith', browser);
    const secrets = [APP.clientSecret, APP.webhookSecret!, 'PRIVATE KEY'];
    const { rows } = await console_.pool.query('SELECT * FROM corellia_github_app');
    expect(rows).toHaveLength(1);
    const bodies = await Promise.all(['/api/me', '/api/orgs', '/api/jobs', '/api/openapi.json', '/api/health'].map(async (p) => (await browser.request(p)).text()));
    for (const text of [JSON.stringify(rows), ...bodies]) for (const s of secrets) expect(text).not.toContain(s);
  });

  it('lets the token holder claim admin later, and nobody else', async () => {
    await createdApp(console_.browser());
    const ada = await console_.signIn('ada');
    expect((await ada.request('/api/setup/claim', { method: 'POST' })).status).toBe(403);
    expect((await begin(ada, {})).status).toBe(403);

    expect((await ada.request('/api/setup/claim', { method: 'POST', headers: auth })).status).toBe(200);
    console_.advance(16 * MINUTE);
    expect(await isAdmin(await console_.signIn('ada', ada))).toBe(false);

    await ada.request('/api/setup/claim', { method: 'POST', headers: auth });
    expect(await isAdmin(await console_.signIn('ada', ada))).toBe(true);
    expect(await isAdmin(await console_.signIn('ada'))).toBe(true);
  });

  it('gives a factory admin the operator\'s view, on a live GitHub session', async () => {
    await createdApp(console_.browser());
    await console_.job('operator-job', 'pinned-checkout', null);
    const keith = console_.browser();
    await keith.request('/api/setup/claim', { method: 'POST', headers: auth });
    await console_.signIn('keith', keith);
    expect((await keith.json<{ jobs: unknown[] }>('/api/jobs')).jobs).toHaveLength(1);
    expect((await keith.request('/api/jobs/operator-job/cancel', { method: 'POST' })).status).toBe(200);
    console_.github.revoke(console_.github.user('keith'));
    console_.advance(61 * MINUTE);
    expect((await keith.request('/api/jobs')).status).toBe(401);
  });

  it('will not start on an App it cannot unseal, or with half an environment', async () => {
    const { pool } = console_;
    const open = (env: Record<string, string>) => openIdentity({ pool, env, originOf: () => ORIGIN });
    expect(await open({})).toBeUndefined();
    expect(await open({ CORELLIA_SECRET_KEY: SECRET_KEY })).toBeDefined();
    await expect(open({ ...ENV })).rejects.toThrow(/CORELLIA_SECRET_KEY/);
    await createdApp(console_.browser());
    await expect(open({})).rejects.toThrow(/CORELLIA_SECRET_KEY/);
    await expect(open({ CORELLIA_SECRET_KEY: 'b'.repeat(64) })).rejects.toThrow(/did not open/);
  });
});
