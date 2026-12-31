/** Signing in with GitHub, the session it leaves, and what an attacker gets from each piece. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSecretBox } from '../src/factory.js';
import { Identity } from '../src/identity/identity.js';
import { DB_URL, MINUTE, openConsole, ORIGIN, SECRET_KEY, type Browser, type ConsoleHarness } from './console-harness.js';
import { APP } from './fake-github.js';

interface MeBody {
  mode: string;
  viewer: { kind: string; user: { id: string; login: string } | null; factoryAdmin: boolean; orgs: { login: string; role: string; status: string }[] } | null;
  installUrl: string | null;
}

const HOUR = 60 * MINUTE;

describe.skipIf(!DB_URL)('sign in with GitHub', () => {
  let console_: ConsoleHarness;

  beforeEach(async () => {
    console_ = await openConsole('signin');
  });
  afterEach(async () => {
    await console_.close();
  });

  const me = (browser: Browser) => browser.json<MeBody>('/api/me');

  it('signs a user in and out, and reports them with their orgs and roles', async () => {
    const { github } = console_;
    const acme = github.org('acme');
    const ada = github.user('ada');
    github.install(acme, ['widgets']);
    github.allow(ada, 'acme/widgets', 'push');
    github.setRole(ada, acme, 'admin');

    const browser = console_.browser();
    expect(await me(browser)).toMatchObject({ mode: 'github', viewer: null, installUrl: 'https://github.com/apps/corellia-test/installations/new' });

    await console_.signIn('ada', browser);
    expect((await me(browser)).viewer).toEqual({
      kind: 'user',
      user: { id: String(ada.id), login: 'ada' },
      factoryAdmin: false,
      orgs: [{ id: String(acme.id), login: 'acme', accountType: 'Organization', status: 'active', role: 'admin' }],
    });

    const cookie = browser.sessionCookie!;
    expect((await browser.request('/api/auth/logout', { method: 'POST' })).status).toBe(204);
    expect(browser.sessionCookie).toBeUndefined();
    const replay = await console_.app.request('/api/jobs', { headers: { cookie: `__Host-corellia-session=${cookie}` } });
    expect(replay.status).toBe(401);
  });

  it('asks GitHub for a state, a PKCE challenge, and its own callback', async () => {
    const res = await console_.browser().request('/api/auth/login');
    const url = new URL(res.headers.get('location')!);
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/login/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: APP.clientId,
      redirect_uri: `${ORIGIN}/api/auth/callback`,
      code_challenge_method: 'S256',
      state: expect.stringMatching(/^[\w-]{43}$/),
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
    });
  });

  it('sets every cookie httpOnly, Secure, SameSite, and bound to this host', async () => {
    const browser = console_.browser();
    const leave = await browser.request('/api/auth/login');
    const back = await browser.request(console_.github.approve(leave.headers.get('location')!, console_.github.user('ada')));
    const lines = [...leave.headers.getSetCookie(), ...back.headers.getSetCookie()];
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines) expect(line).toMatch(/^__Host-corellia-[^;]*;(?=.*HttpOnly)(?=.*Secure)(?=.*SameSite=Lax)(?=.*Path=\/)(?!.*Domain)/);
  });

  it('refuses a callback this browser did not begin, and one with the wrong state', async () => {
    const { github } = console_;
    // The attacker begins a sign-in as themselves and feeds the victim the result.
    const attacker = console_.browser();
    const lure = github.approve((await attacker.request('/api/auth/login')).headers.get('location')!, github.user('mallory'));

    const victim = console_.browser();
    expect((await victim.request(lure)).headers.get('location')).toBe('/?signin=expired');
    await victim.request('/api/auth/login');
    expect((await victim.request(lure)).headers.get('location')).toBe('/?signin=expired');
    expect(victim.sessionCookie).toBeUndefined();
  });

  it('refuses a stolen code: only the verifier in the original browser redeems it', async () => {
    const { github } = console_;
    const victim = console_.browser();
    const back = new URL(github.approve((await victim.request('/api/auth/login')).headers.get('location')!, github.user('ada')));

    const thief = console_.browser();
    const own = new URL((await thief.request('/api/auth/login')).headers.get('location')!);
    const spliced = `/api/auth/callback?code=${back.searchParams.get('code')}&state=${own.searchParams.get('state')}`;
    expect((await thief.request(spliced)).headers.get('location')).toBe('/?signin=refused');
    expect(thief.sessionCookie).toBeUndefined();
  });

  it('expires a sign-in left waiting, and works once per attempt', async () => {
    const { github } = console_;
    const browser = console_.browser();
    const slow = github.approve((await browser.request('/api/auth/login')).headers.get('location')!, github.user('ada'));
    console_.advance(11 * MINUTE);
    expect((await browser.request(slow)).headers.get('location')).toBe('/?signin=expired');

    const back = github.approve((await browser.request('/api/auth/login')).headers.get('location')!, github.user('ada'));
    expect((await browser.request(back)).headers.get('location')).toBe('/');
    expect((await browser.request(back)).headers.get('location')).toBe('/?signin=expired');
  });

  it('never keeps a session id the browser arrived with', async () => {
    const browser = console_.browser();
    browser.jar.set('__Host-corellia-session', 'fixed-by-attacker');
    await console_.signIn('ada', browser);
    const first = browser.sessionCookie!;
    expect(first).not.toBe('fixed-by-attacker');

    await console_.signIn('ada', browser);
    expect(browser.sessionCookie).not.toBe(first);
    const { rows } = await console_.pool.query('SELECT id FROM corellia_sessions');
    expect(rows).toHaveLength(1);
  });

  it('returns to a path on this console and nowhere else', async () => {
    const land = async (returnTo: string) => {
      const browser = console_.browser();
      const leave = await browser.request(`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
      return (await browser.request(console_.github.approve(leave.headers.get('location')!, console_.github.user('ada')))).headers.get('location');
    };
    expect(await land('/jobs/a-1')).toBe('/jobs/a-1');
    expect(await land('//evil.example')).toBe('/');
    expect(await land('https://evil.example')).toBe('/');
  });

  it('refuses a cookie-carried change from another site, and a cookie beside a wrong token', async () => {
    const browser = await console_.signIn('ada');
    const post = (headers: Record<string, string>) => browser.request('/api/auth/logout', { method: 'POST', headers });
    expect((await post({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ origin: 'null' })).status).toBe(403);
    const bare = await console_.app.request('/api/auth/logout', { method: 'POST', headers: { cookie: `__Host-corellia-session=${browser.sessionCookie}` } });
    expect(bare.status).toBe(403);
    expect((await browser.request('/api/jobs', { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await browser.request('/api/jobs')).status).toBe(200);
  });

  it('refreshes an expired token once, however many requests need it', async () => {
    const browser = await console_.signIn('ada');
    console_.advance(9 * HOUR);
    const before = console_.github.calls.length;
    const statuses = await Promise.all(Array.from({ length: 6 }, async () => (await browser.request('/api/jobs')).status));
    expect(statuses).toEqual(Array(6).fill(200));
    expect(console_.github.calls.slice(before).filter((p) => p === '/login/oauth/access_token')).toHaveLength(1);
  });

  it('serialises a refresh between replicas, so neither spends a dead token', async () => {
    const browser = await console_.signIn('ada');
    const replica = new Identity({
      pool: console_.pool,
      box: createSecretBox(SECRET_KEY),
      originOf: () => ORIGIN,
      envApp: APP,
      fetchImpl: console_.github.fetch,
      now: () => console_.now(),
    });
    console_.advance(9 * HOUR);
    const [here, there] = await Promise.all([console_.identity.sessions.find(browser.sessionCookie!), replica.sessions.find(browser.sessionCookie!)]);
    expect(here?.user.login).toBe('ada');
    expect(there?.user.login).toBe('ada');
  });

  it('keeps the session when its token is replaced while GitHub is being read with the old one', async () => {
    const { github, identity } = console_;
    github.install(github.org('acme'), ['widgets']);
    github.allow(github.user('ada'), 'acme/widgets', 'pull');
    const browser = await console_.signIn('ada');
    const session = await identity.sessions.find(browser.sessionCookie!);
    github.onAnswer = async (path) => {
      if (path !== '/user/installations') return;
      github.onAnswer = null;
      console_.advance(8 * HOUR - 30_000);
      await identity.sessions.accessToken(session!.id);
      console_.advance(-(8 * HOUR - 30_000));
    };
    expect(await browser.json('/api/orgs')).toMatchObject({ orgs: [{ login: 'acme' }] });
  });

  it('ends the session when GitHub refuses the refresh, but not when GitHub is unreachable', async () => {
    const { github } = console_;
    const browser = await console_.signIn('ada');
    await browser.request('/api/jobs');
    console_.advance(9 * HOUR);

    github.down = true;
    expect((await browser.request('/api/jobs')).status).toBe(503);
    github.down = false;
    expect((await browser.request('/api/jobs')).status).toBe(200);

    github.revoke(github.user('ada'));
    console_.advance(9 * HOUR);
    expect((await browser.request('/api/jobs')).status).toBe(401);
    expect((await console_.pool.query('SELECT 1 FROM corellia_sessions')).rows).toHaveLength(0);
  });

  it('ends a session after its lifetime, however active', async () => {
    const browser = await console_.signIn('ada');
    console_.advance(29 * 24 * HOUR);
    expect((await browser.request('/api/jobs')).status).toBe(200);
    console_.advance(2 * 24 * HOUR);
    expect((await browser.request('/api/jobs')).status).toBe(401);
  });

  it('leaves nothing usable in a copy of the database', async () => {
    const browser = await console_.signIn('ada');
    await browser.request('/api/jobs');
    const { rows } = await console_.pool.query<Record<string, unknown>>('SELECT * FROM corellia_sessions');
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(browser.sessionCookie);
    expect(dump).not.toMatch(/gh[ur]_/);

    // The stored id is not a cookie, and a sealed token moved to another session does not open.
    const asCookie = await console_.app.request('/api/jobs', { headers: { cookie: `__Host-corellia-session=${String(rows[0]!['id'])}` } });
    expect(asCookie.status).toBe(401);
    const mallory = await console_.signIn('mallory');
    await console_.pool.query(
      `UPDATE corellia_sessions SET access_token_sealed = $1 WHERE user_id = $2`,
      [rows[0]!['access_token_sealed'], String(console_.github.user('mallory').id)],
    );
    await console_.pool.query('UPDATE corellia_memberships SET verified_at = 0');
    console_.advance(61 * MINUTE);
    expect((await mallory.request('/api/jobs')).status).toBe(401);
  });
});
