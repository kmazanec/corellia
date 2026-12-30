/**
 * An org's model keys, from the settings page to the worker that spends them:
 * a key is saved only once its provider accepts it, opens only for its org, and
 * appears nowhere a person or a log could read it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSecretBox, PgCredentialProvider, type JobRecord } from '../src/factory.js';
import { DB_URL, openConsole, SECRET_KEY, type Browser, type ConsoleHarness } from './console-harness.js';
import { APP } from './fake-github.js';

const KEY = 'sk-or-v1-a-secret-nobody-else-may-see-7f3a';
const OTHER_KEY = 'sk-or-v1-the-key-that-comes-after-it-99zz';
const HOUSE = 'sk-or-house';

interface Listed {
  keys: { provider: string; label: string | null; last4: string; setBy: string; status: string; checkedAt: number }[];
  houseKeyAllowed: boolean;
}

describe.skipIf(!DB_URL)('model keys', () => {
  let console_: ConsoleHarness;
  let acme: string;
  let boss: Browser;

  beforeEach(async () => {
    console_ = await openConsole('modelkeys');
    const { github, signIn } = console_;
    const org = github.org('acme');
    acme = String(org.id);
    github.install(org, ['widgets']);
    github.allow(github.user('boss'), 'acme/widgets', 'admin');
    github.setRole(github.user('boss'), org, 'admin');
    boss = await signIn('boss');
    console_.providers.issue(KEY);
    await boss.json('/api/orgs');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await console_.close();
  });

  const path = (provider = 'openrouter') => `/api/orgs/${acme}/model-keys/${provider}`;
  const save = (body: unknown, provider?: string) => boss.request(path(provider), { method: 'PUT', body });
  const listed = () => boss.json<Listed>(`/api/orgs/${acme}/model-keys`);

  /** The model key a worker would run one of acme's jobs on. */
  async function workerKey() {
    const provider = new PgCredentialProvider({
      pool: console_.pool,
      box: createSecretBox(SECRET_KEY),
      hostAppKey: APP,
      houseKeys: { OPENROUTER_API_KEY: HOUSE },
      fetchImpl: console_.github.fetch,
      now: console_.now,
      sleep: async () => {},
    });
    const { model } = await provider.forJob({ id: 'j', repo: 'acme/widgets', repoId: String(console_.github.repo('acme/widgets').id), orgId: acme } as JobRecord);
    return model;
  }

  it('reaches the worker as it was saved, and is shown only by its last four characters', async () => {
    const saved = await save({ key: ` ${KEY}\n`, label: 'Team key' });
    expect(saved.status).toBe(200);
    const { keys, houseKeyAllowed } = await listed();
    expect(houseKeyAllowed).toBe(false);
    expect(keys).toEqual([{ provider: 'openrouter', label: 'Team key', last4: '7f3a', setBy: 'boss', setAt: expect.any(Number), status: 'valid', checkedAt: expect.any(Number) }]);
    expect(await workerKey()).toMatchObject({ source: 'org', env: { OPENROUTER_API_KEY: KEY } });
  });

  it('replaces a key under a new id, and removes it', async () => {
    await save({ key: KEY, label: 'First' });
    const first = await workerKey();
    console_.providers.issue(OTHER_KEY);
    expect((await save({ key: OTHER_KEY })).status).toBe(200);
    expect((await listed()).keys).toMatchObject([{ last4: '99zz', label: null }]);
    const second = await workerKey();
    expect(second?.env).toEqual({ OPENROUTER_API_KEY: OTHER_KEY });
    expect(second?.keyId).not.toBe(first?.keyId);

    expect((await boss.request(path(), { method: 'DELETE' })).status).toBe(204);
    expect((await listed()).keys).toEqual([]);
    expect((await boss.request(path(), { method: 'DELETE' })).status).toBe(404);
    await expect(workerKey()).rejects.toThrow(/acme has no model API key/);
  });

  it('asks each provider about its own key, and saves none the provider refuses', async () => {
    const { providers } = console_;
    await save({ key: KEY });
    const cases = [
      ['openrouter', 'sk-or-v1-never-issued-by-anyone', /not saved: OpenRouter says it is invalid or revoked/],
      ['openrouter', providers.issue('sk-or-v1-spent-to-the-last-cent', 'at-its-limit'), /OpenRouter says it has no credit left/],
      ['openrouter', providers.issue('sk-or-v1-only-manages-other-keys', 'manages-keys-only'), /OpenRouter does not let it call models/],
      ['anthropic', 'sk-ant-never-issued-by-anyone', /Anthropic says it is invalid or revoked/],
    ] as const;
    for (const [provider, key, reason] of cases) {
      const res = await save({ key }, provider);
      expect(res.status, key).toBe(422);
      expect(((await res.json()) as { error: string }).error).toMatch(reason);
      expect(providers.asked.at(-1)).toBe(`${provider}:${key}`);
    }
    expect((await listed()).keys).toMatchObject([{ provider: 'openrouter', last4: '7f3a' }]);
    expect((await save({ key: providers.issue('sk-ant-a-key-that-does-work') }, 'anthropic')).status).toBe(200);
  });

  it('does not call a key bad because its provider is having trouble', async () => {
    await save({ key: KEY });
    const outages: (() => Response)[] = [
      () => { throw new TypeError('fetch failed'); },
      () => new Response('upstream unavailable', { status: 502 }),
      () => Response.json({ error: 'slow down' }, { status: 429 }),
      // Something between here and the provider answered, not the provider.
      () => new Response('<html>Sign in to the network</html>', { status: 401 }),
      () => new Response('<html>Sign in to the network</html>', { status: 200 }),
    ];
    for (const outage of outages) {
      console_.providers.outage = outage;
      const res = await save({ key: OTHER_KEY });
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toMatch(/OpenRouter could not be asked.*nothing was changed/);
    }
    expect((await listed()).keys).toMatchObject([{ last4: '7f3a', status: 'valid' }]);
  });

  it('never lets a key out: not in a response, a refusal, a log, an event, or a readable column', async () => {
    const { providers, pool } = console_;
    const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    const attempts: [unknown, (() => Response)?][] = [
      [{ key: KEY, label: 'fine' }],
      [{ key: 'sk-or-v1-refused-and-quoted-back' }],
      [{ key: KEY, label: `prod ${KEY}` }],
      [{ key: `${KEY}\nX-Injected: 1` }],
      [{ key: `${KEY} trailing words` }],
      [{ key: [KEY] }],
      [{ key: { value: KEY } }],
      [{ label: KEY }],
      [{ key: KEY.slice(0, 12) }],
      [{ key: KEY }, () => { throw new Error(`Headers.append: "Bearer ${KEY}" is an invalid header value`); }],
      [{ key: KEY }, () => Response.json({ error: { message: `no such key ${KEY}` } }, { status: 500 })],
    ];
    const seen: string[] = [];
    for (const [body, outage] of attempts) {
      providers.outage = outage ?? null;
      const res = await save(body);
      seen.push(await res.text(), JSON.stringify([...res.headers]));
    }
    providers.outage = null;
    seen.push(JSON.stringify(await listed()), await (await boss.request('/api/orgs')).text());
    // A commission checks the stored key again; make that fail too.
    providers.issue(KEY, 'at-its-limit');
    console_.advance(10 * 60_000);
    seen.push(String(await console_.identity.modelKeys.problem(acme)));
    for (const table of ['corellia_events', 'corellia_org_keys', 'corellia_orgs']) {
      seen.push(JSON.stringify((await pool.query(`SELECT * FROM ${table}`)).rows));
    }
    seen.push(JSON.stringify(written.flatMap((spy) => spy.mock.calls.map((args) => args.map(String)))));

    const all = seen.join('\n');
    for (const secret of [KEY, KEY.slice(0, 12), KEY.slice(9), 'refused-and-quoted-back']) expect(all).not.toContain(secret);
    expect(all).toContain('7f3a');
  });

  it("offers the operator's key only to the orgs a factory admin lets use it", async () => {
    await expect(workerKey()).rejects.toThrow(/a factory admin can let the org use the factory's key/);
    const allow = (allowed: boolean) => console_.operator(`/api/orgs/${acme}/house-key`, { method: 'PUT', body: { allowed } });
    expect(await (await allow(true)).json()).toEqual({ allowed: true });
    expect(await workerKey()).toMatchObject({ source: 'house', env: { OPENROUTER_API_KEY: HOUSE } });
    expect(await (await console_.operator('/api/orgs')).json()).toMatchObject({ orgs: [{ id: acme, houseKeyAllowed: true }] });
    await allow(false);
    await expect(workerKey()).rejects.toThrow(/acme has no model API key/);
    expect((await console_.operator('/api/orgs/424242/house-key', { method: 'PUT', body: { allowed: true } })).status).toBe(404);
  });
});

describe.skipIf(!DB_URL)("the operator's own org", () => {
  it('starts out allowed the operator\'s key, unlike any other, until a factory admin says otherwise', async () => {
    const console_ = await openConsole('ownorg', { envApp: null });
    try {
      const { github, identity } = console_;
      const own = github.org('the-operator');
      await identity.apps.adopt({ ...APP, name: 'corellia-test', ownerLogin: own.login, ownerId: String(own.id) });
      github.install(own, ['factory']);
      github.install(github.org('acme'), ['widgets']);
      const allowed = async () => {
        await identity.sync();
        return Object.fromEntries((await identity.installations.list()).map((o) => [o.login, o.houseKeyAllowed]));
      };
      expect(await allowed()).toEqual({ 'the-operator': true, acme: false });
      await identity.modelKeys.allowHouseKey(String(own.id), false);
      console_.advance(1000);
      expect(await allowed()).toEqual({ 'the-operator': false, acme: false });
    } finally {
      await console_.close();
    }
  });
});
