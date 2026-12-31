/**
 * Who may use each settings route. Someone who cannot see an org or repo is told
 * it does not exist, someone who can see it but may not change it is told so, and
 * a change that a page on another site sent is refused whoever is signed in.
 *
 * `acme` installed the App on `widgets`. Ada administers the repo and the org,
 * Rex only the repo, Wes writes to it, and Gus belongs to `globex` alone.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DB_URL, openConsole, type Browser, type ConsoleHarness } from './console-harness.js';

const KEY = 'sk-or-v1-acme-pays-for-its-own-jobs';
const HOUSE_KEY = { allowed: true };

type Request = [method: string, path: string, body?: unknown];

describe.skipIf(!DB_URL)('settings access', () => {
  let console_: ConsoleHarness;
  let acme: string;
  let people: Record<'ada' | 'rex' | 'wes' | 'gus', Browser>;

  beforeEach(async () => {
    console_ = await openConsole('settingsaccess');
    const { github, ready, signIn, providers } = console_;
    const org = github.org('acme');
    acme = String(org.id);
    github.install(org, ['widgets']);
    github.install(github.org('globex'), ['ledger']);
    github.allow(github.user('gus'), 'globex/ledger', 'admin');
    github.setRole(github.user('gus'), github.org('globex'), 'admin');
    for (const [login, permission, role] of [['ada', 'admin', 'admin'], ['rex', 'admin', 'member'], ['wes', 'push', 'member']] as const) {
      github.allow(github.user(login), 'acme/widgets', permission);
      github.setRole(github.user(login), org, role);
    }
    providers.issue(KEY);
    await ready('acme/widgets');
    people = { ada: await signIn('ada'), rex: await signIn('rex'), wes: await signIn('wes'), gus: await signIn('gus') };
  });
  afterEach(async () => {
    await console_.close();
  });

  const orgAdminRoutes = (): Request[] => [
    ['GET', `/api/orgs/${acme}/model-keys`],
    ['PUT', `/api/orgs/${acme}/model-keys/openrouter`, { key: KEY }],
    ['DELETE', `/api/orgs/${acme}/model-keys/openrouter`],
  ];
  const repoAdminRoutes: Request[] = [
    ['PATCH', '/api/repos/acme/widgets', { declaredScripts: { test: 'npm-script:test' } }],
    ['POST', '/api/repos/acme/widgets/sync'],
    ['POST', '/api/repos/acme/widgets/disable'],
  ];
  const remove: Request = ['DELETE', '/api/repos/acme/widgets'];
  const enable: Request = ['POST', '/api/repos', { repo: 'acme/widgets' }];
  const read: Request = ['GET', '/api/repos/acme/widgets'];
  const houseKey = (): Request => ['PUT', `/api/orgs/${acme}/house-key`, HOUSE_KEY];
  const everyRoute = (): Request[] => [...orgAdminRoutes(), ...repoAdminRoutes, enable, read, houseKey(), remove];

  const send = (browser: Browser, [method, path, body]: Request, headers: Record<string, string> = {}) =>
    browser.request(path, { method, headers, ...(body === undefined ? {} : { body }) });
  const answers = async (browser: Browser, routes: Request[]) => {
    const statuses: number[] = [];
    for (const route of routes) statuses.push((await send(browser, route)).status);
    return statuses;
  };

  it('covers every settings route the API document lists', async () => {
    const doc = (await (await console_.app.request('/api/openapi.json')).json()) as { paths: Record<string, Record<string, { tags: string[] }>> };
    const documented = Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.entries(methods).filter(([, { tags }]) => tags.includes('settings') || tags.includes('repos')).map(([method]) => `${method.toUpperCase()} /api${path}`),
    );
    const tested = everyRoute().map(([method, path]) =>
      `${method} ${path}`.replace(acme, '{orgId}').replace('/openrouter', '/{provider}').replace('acme/widgets', '{owner}/{name}'),
    );
    expect([...tested, 'GET /api/repos/available'].sort()).toEqual(documented.sort());
  });

  it('tells an outsider nothing exists', async () => {
    for (const route of everyRoute()) {
      const res = await send(people.gus, route);
      expect(res.status, route.join(' ')).toBe(404);
      const nowhere = route.map((part) => (typeof part === 'string' ? part.replace(acme, '999999').replace('acme/widgets', 'no/where') : part)) as Request;
      if (route === enable) nowhere[2] = { repo: 'no/where' };
      const missing = await send(people.gus, nowhere);
      expect([missing.status, (await missing.text()).replace('no/where', 'X').replace('999999', 'X')]).toEqual([404, (await res.text()).replace('acme/widgets', 'X').replace(acme, 'X')]);
    }
    expect(await people.gus.json('/api/repos/available')).toMatchObject({ repos: [{ repo: 'globex/ledger' }] });
    expect(await people.gus.json('/api/repos')).toEqual({ repos: [] });
  });

  it('lets a member without the right see, but not change', async () => {
    expect(await answers(people.wes, [...orgAdminRoutes(), ...repoAdminRoutes, enable, houseKey(), remove])).toEqual([403, 403, 403, 403, 403, 403, 403, 403, 403]);
    expect((await send(people.wes, read)).status).toBe(200);
  });

  it("separates running a repo from spending the org's money", async () => {
    // A repo admin who is not an org admin configures, stops, and removes a repo, but may not start it or touch the key.
    expect(await answers(people.rex, orgAdminRoutes())).toEqual([403, 403, 403]);
    expect(await answers(people.rex, repoAdminRoutes)).toEqual([200, 200, 200]);
    expect((await send(people.rex, enable)).status).toBe(403);
    expect((await send(people.rex, remove)).status).toBe(204);
  });

  it("lets an admin of both do everything except grant the operator's key", async () => {
    expect(await answers(people.ada, [...orgAdminRoutes().slice(0, 2), ...repoAdminRoutes, enable])).toEqual([200, 200, 200, 200, 200, 200]);
    expect((await send(people.ada, orgAdminRoutes()[2]!)).status).toBe(204);
    expect((await send(people.ada, houseKey())).status).toBe(403);
    expect((await console_.operator(`/api/orgs/${acme}/house-key`, { method: 'PUT', body: HOUSE_KEY })).status).toBe(200);
  });

  it('refuses every change sent from another site, and does nothing for it', async () => {
    const before = await people.ada.json('/api/repos/acme/widgets');
    for (const route of everyRoute().filter(([method]) => method !== 'GET')) {
      for (const origin of ['https://evil.example', 'null', '']) {
        const res = await send(people.ada, route, { origin });
        expect([res.status, await res.text()], route.join(' ')).toEqual([403, '{"error":"cross-site request refused"}']);
      }
    }
    expect(await people.ada.json('/api/repos/acme/widgets')).toEqual(before);
    expect(await people.ada.json(`/api/orgs/${acme}/model-keys`)).toMatchObject({ keys: [], houseKeyAllowed: true });
  });

  it('stops trusting a right within minutes of GitHub taking it away', async () => {
    const { github, advance } = console_;
    github.allow(github.user('ada'), 'acme/widgets', 'pull');
    github.setRole(github.user('ada'), github.org('acme'), 'member');
    advance(6 * 60_000);
    expect(await answers(people.ada, [...repoAdminRoutes, enable, remove, orgAdminRoutes()[1]!])).toEqual([403, 403, 403, 403, 403, 403]);
  });

  it("does not show a repo's settings to the new owner of its name", async () => {
    await console_.pool.query(`UPDATE corellia_repos SET org_id = 'an-org-that-is-gone'`);
    await console_.model.sync();
    expect((await send(people.ada, read)).status).toBe(404);
    for (const change of [repoAdminRoutes[0]!, remove]) expect((await send(people.ada, change)).status).toBe(404);
    expect(await people.ada.json('/api/repos')).toEqual({ repos: [] });
    expect(await people.ada.json('/api/repos/available')).toMatchObject({ repos: [{ repo: 'acme/widgets' }] });
  });
});
