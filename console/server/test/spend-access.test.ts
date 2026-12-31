/**
 * Who may see and set spend caps and billing (ADR-063).
 *
 * `acme` installed the App on `widgets`. Ada administers the org, Wes writes to
 * the repo as a member, and Gus belongs to `globex` alone.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DB_URL, openConsole, type Browser, type ConsoleHarness } from './console-harness.js';

type Request = [method: string, path: string, body?: unknown];

describe.skipIf(!DB_URL)('spend and billing access', () => {
  let console_: ConsoleHarness;
  let acme: string;
  let people: Record<'ada' | 'wes' | 'gus', Browser>;

  beforeEach(async () => {
    console_ = await openConsole('spendaccess', { billing: true });
    const { github, ready, signIn } = console_;
    const org = github.org('acme');
    acme = String(org.id);
    github.install(org, ['widgets']);
    github.install(github.org('globex'), ['ledger']);
    github.allow(github.user('gus'), 'globex/ledger', 'admin');
    github.setRole(github.user('gus'), github.org('globex'), 'admin');
    for (const [login, permission, role] of [['ada', 'admin', 'admin'], ['wes', 'push', 'member']] as const) {
      github.allow(github.user(login), 'acme/widgets', permission);
      github.setRole(github.user(login), org, role);
    }
    await ready('acme/widgets');
    people = { ada: await signIn('ada'), wes: await signIn('wes'), gus: await signIn('gus') };
  });
  afterEach(async () => {
    await console_.close();
  });

  const path = (rest: string) => `/api/orgs/${acme}/${rest}`;
  const idOf = (login: string) => String(console_.github.user(login).id);
  const memberRoutes = (): Request[] => [
    ['GET', path('spend')],
    ['GET', path('billing')],
  ];
  const orgAdminRoutes = (): Request[] => [
    ['PUT', path('spend-cap'), { capUsd: 50 }],
    ['PUT', path('user-spend-caps/wes'), { capUsd: 5 }],
    ['PUT', path('billing/markup'), { markupPercent: 20 }],
    ['POST', path('billing/checkout'), { markupPercent: 20 }],
    ['POST', path('billing/portal')],
  ];
  const orgRouteForFactoryAdmins = (): Request => ['PUT', path('house-key-spend-cap'), { capUsd: 100 }];
  const factoryRoutes: Request[] = [
    ['GET', '/api/billing'],
    ['PUT', '/api/billing/markup', { markupPercent: 20 }],
  ];

  const send = (browser: Browser, [method, to, body]: Request, headers: Record<string, string> = {}) =>
    browser.request(to, { method, headers, ...(body === undefined ? {} : { body }) });
  const answers = async (browser: Browser, routes: Request[]) => {
    const statuses: number[] = [];
    for (const route of routes) statuses.push((await send(browser, route)).status);
    return statuses;
  };
  const all = <T,>(routes: unknown[], status: T): T[] => routes.map(() => status);

  it('covers every spend and billing route the API document lists', async () => {
    const doc = (await (await console_.app.request('/api/openapi.json')).json()) as { paths: Record<string, Record<string, { tags: string[] }>> };
    const documented = Object.entries(doc.paths).flatMap(([to, methods]) =>
      Object.entries(methods).filter(([, { tags }]) => tags.includes('spend') || tags.includes('billing')).map(([method]) => `${method.toUpperCase()} /api${to}`),
    );
    const tested = [...memberRoutes(), ...orgAdminRoutes(), orgRouteForFactoryAdmins(), ...factoryRoutes].map(([method, to]) => `${method} ${to}`.replace(acme, '{orgId}').replace('/wes', '/{login}'));
    expect([...tested, 'POST /api/billing/webhook'].sort()).toEqual(documented.sort());
  });

  it('tells an outsider the org does not exist', async () => {
    const routes = [...memberRoutes(), ...orgAdminRoutes(), orgRouteForFactoryAdmins()];
    expect(await answers(people.gus, routes)).toEqual(all(routes, 404));
    expect(await answers(people.gus, factoryRoutes)).toEqual(all(factoryRoutes, 403));
  });

  it('lets a member look and change nothing', async () => {
    expect(await answers(people.wes, memberRoutes())).toEqual(all(memberRoutes(), 200));
    const routes = [...orgAdminRoutes(), orgRouteForFactoryAdmins(), ...factoryRoutes];
    expect(await answers(people.wes, routes)).toEqual(all(routes, 403));
    expect((await console_.pool.query('SELECT * FROM corellia_spend_caps')).rows).toEqual([]);
  });

  it('refuses a collaborator from outside the org everything but the repo they were given', async () => {
    console_.github.allow(console_.github.user('contractor'), 'acme/widgets', 'push');
    const contractor = await console_.signIn('contractor');
    expect(await contractor.json('/api/me')).toMatchObject({ viewer: { orgs: [{ id: acme, login: 'acme', role: 'collaborator' }] } });
    const keys: Request[] = [
      ['GET', path('model-keys')],
      ['PUT', path('model-keys/openrouter'), { key: 'sk-or-v1-0123456789abcdef0123' }],
      ['DELETE', path('model-keys/openrouter')],
      ['PUT', path('house-key'), { allowed: true }],
    ];
    const routes = [...memberRoutes(), ...orgAdminRoutes(), orgRouteForFactoryAdmins(), ...keys];
    expect(await answers(contractor, routes)).toEqual(all(routes, 403));
    expect(await (await send(contractor, memberRoutes()[0]!)).json()).toEqual({ error: expect.stringMatching(/only members of acme.*outside collaborator/) as string });

    await console_.identity.spendCaps.capOrg(acme, { capUsd: 5, by: 'ada' });
    const commission = (spendCeilingUsd: number) => contractor.request('/api/jobs', { method: 'POST', body: { title: 'A task', repo: 'acme/widgets', description: 'd', spendCeilingUsd } });
    const refused = await commission(6);
    expect(refused.status).toBe(422);
    expect(JSON.stringify(await refused.json())).not.toMatch(/\$/);
    expect((await commission(5)).status).toBe(201);
  });

  it('keeps a cap on an account through a change of login, and refuses one on nobody it knows', async () => {
    expect((await send(people.ada, ['PUT', path('user-spend-caps/WES'), { capUsd: 5 }])).status).toBe(200);
    const commission = (browser: Browser) => browser.request('/api/jobs', { method: 'POST', body: { title: 'A task', repo: 'acme/widgets', description: 'd', spendCeilingUsd: 6 } });
    expect((await commission(people.wes)).status).toBe(422);
    console_.github.user('wes').login = 'wes-2';
    const renamed = console_.browser();
    const leave = await renamed.request('/api/auth/login');
    await renamed.request(console_.github.approve(leave.headers.get('location')!, console_.github.user('wes')));
    const refused = await commission(renamed);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ error: expect.stringMatching(/wes-2's spend cap in acme/) as string });
    expect((await people.ada.json<{ users: unknown[] }>(path('spend'))).users).toEqual([expect.objectContaining({ login: 'wes-2', userId: idOf('wes'), capUsd: 5 })]);

    const unknown = await send(people.ada, ['PUT', path('user-spend-caps/nobody'), { capUsd: 5 }]);
    expect(unknown.status).toBe(422);
    expect(await unknown.json()).toEqual({ error: expect.stringMatching(/nobody called nobody has signed in/) as string });
  });

  it("leaves the operator's limits and markup to factory admins, whoever runs the org", async () => {
    const routes = [orgRouteForFactoryAdmins(), ...factoryRoutes];
    expect(await answers(people.ada, routes)).toEqual(all(routes, 403));
    for (const [method, to, body] of routes) expect((await console_.operator(to, { method, ...(body === undefined ? {} : { body }) })).status).toBe(200);
    expect(await answers(people.ada, orgAdminRoutes())).toEqual([200, 200, 409, 200, 200]);
    expect((await console_.pool.query('SELECT scope, user_id, cap_micros::int AS cap, set_by FROM corellia_spend_caps ORDER BY scope')).rows).toEqual([
      { scope: 'house', user_id: '', cap: 100_000_000, set_by: 'operator token' },
      { scope: 'org', user_id: '', cap: 50_000_000, set_by: 'ada' },
      { scope: 'user', user_id: idOf('wes'), cap: 5_000_000, set_by: 'ada' },
    ]);
  });

  it('refuses a change another site sent on an admin\'s behalf', async () => {
    const routes = orgAdminRoutes();
    for (const route of routes) expect((await send(people.ada, route, { origin: 'https://evil.test' })).status).toBe(403);
    expect(console_.stripe.calls).toEqual([]);
  });

  it("shows a member the org's total and their own spend, and an admin everyone's", async () => {
    await console_.pool.query(
      `INSERT INTO corellia_spend (job_id, run, org_id, user_id, cost_micros, counted_micros, at)
       VALUES ('a', 1, $1, $3, 2000000, 2000000, $2), ('w', 1, $1, $4, 1000000, 1000000, $2), ('g', 1, 'another', $4, 9000000, 9000000, $2)`,
      [acme, console_.now(), idOf('ada'), idOf('wes')],
    );
    const spend = async (browser: Browser) => browser.json<{ org: { spentUsd: number }; users: Array<{ login: string; spentUsd: number }> }>(path('spend'));
    expect(await spend(people.wes)).toMatchObject({ org: { spentUsd: 3 }, users: [{ login: 'wes', spentUsd: 1 }] });
    expect((await spend(people.wes)).users).toHaveLength(1);
    expect((await spend(people.ada)).users.map((u) => u.login)).toEqual(['ada', 'wes']);
  });

  it('takes amounts it can hold exactly, and nothing else', async () => {
    for (const capUsd of [-1, 'ten', undefined, 2_000_000]) expect((await send(people.ada, ['PUT', path('spend-cap'), { capUsd }])).status, String(capUsd)).toBe(400);
    expect((await send(people.ada, ['PUT', path('user-spend-caps/not%20a%20login'), { capUsd: 1 }])).status).toBe(400);
    for (const markupPercent of [-1, 0.005, 5_000]) expect((await console_.operator('/api/billing/markup', { method: 'PUT', body: { markupPercent } })).status, String(markupPercent)).toBe(400);
  });
});
