/**
 * Which stored key a job ran on, from the worker's claim to the org's admins:
 * named by what they called it, still readable once the key has gone, and told
 * to nobody who could not have listed the org's keys.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CredentialedLink } from '../../../src/credentials/credentialed-link.js';
import { createSecretBox, PgCredentialProvider } from '../src/factory.js';
import { DB_URL, openConsole, SECRET_KEY, type Browser, type ConsoleHarness } from './console-harness.js';
import { APP } from './fake-github.js';

const REPO = 'acme/widgets';
const KEY = 'sk-or-v1-a-secret-nobody-else-may-see-7f3a';
const OTHER_KEY = 'sk-or-v1-the-key-that-comes-after-it-99zz';

describe.skipIf(!DB_URL)("a job's model key", () => {
  let console_: ConsoleHarness;
  let acme: string;
  let boss: Browser;

  beforeEach(async () => {
    console_ = await openConsole('jobkey');
    const { github, providers, ready, signIn } = console_;
    const org = github.org('acme');
    acme = String(org.id);
    github.install(org, ['widgets']);
    github.allow(github.user('boss'), REPO, 'admin');
    github.setRole(github.user('boss'), org, 'admin');
    boss = await signIn('boss');
    for (const key of [KEY, OTHER_KEY]) providers.issue(key);
    await ready(REPO);
  });
  afterEach(async () => {
    await console_.close();
  });

  const keyPath = () => `/api/orgs/${acme}/model-keys/openrouter`;
  const save = async (key: string, label?: string) =>
    expect((await boss.request(keyPath(), { method: 'PUT', body: { key, ...(label === undefined ? {} : { label }) } })).status).toBe(200);
  const keyOf = (jobId: string, reader = boss) => reader.json(`/api/jobs/${jobId}/model-key`);

  /** Queue a job and have a worker claim and finish it. */
  async function run(id: string): Promise<void> {
    const { github, job, link, now, pool } = console_;
    await job(id, REPO, acme);
    await link.register({ id: 'w1', repos: [REPO], host: 'box' });
    const provider = new PgCredentialProvider({
      pool,
      box: createSecretBox(SECRET_KEY),
      hostAppKey: APP,
      houseKeys: { OPENROUTER_API_KEY: 'sk-or-house' },
      fetchImpl: github.fetch,
      now,
    });
    const claimed = await new CredentialedLink({ link, provider, recordKeySource: (...held) => link.recordKeySource(...held) }).claim('w1', [REPO]);
    expect(claimed?.job.id).toBe(id);
    await link.finish(id, 'w1', 'done');
  }

  it('is named by the label and last characters its org knows it by, and reads sensibly once the key has gone', async () => {
    await console_.job('waiting', REPO, acme);
    expect(await keyOf('waiting')).toEqual({ source: null, key: null, gone: false });
    await console_.queue.cancel('waiting');

    await run('on-house');
    expect(await keyOf('on-house')).toEqual({ source: 'house', key: null, gone: false });

    await save(KEY, 'Team key');
    await run('on-first');
    const first = { source: 'org', key: { provider: 'openrouter', label: 'Team key', last4: '7f3a' }, gone: false };
    expect(await keyOf('on-first')).toEqual(first);

    // The key that takes its place must not be taken for the one the job used.
    await save(OTHER_KEY);
    expect(await keyOf('on-first')).toEqual({ source: 'org', key: null, gone: true });
    await run('on-second');
    expect(await keyOf('on-second')).toEqual({ source: 'org', key: { provider: 'openrouter', label: null, last4: '99zz' }, gone: false });
    expect((await boss.request(keyPath(), { method: 'DELETE' })).status).toBe(204);
    expect(await keyOf('on-second')).toEqual({ source: 'org', key: null, gone: true });
  });

  it('is told only to those who may list the keys, and is not on the job everyone else reads', async () => {
    const { github, model, operator, pool, signIn } = console_;
    await save(KEY, 'Team key');
    await run('j1');
    await model.sync();
    const org = github.org('acme');
    github.allow(github.user('mel'), REPO, 'admin');
    github.setRole(github.user('mel'), org, 'member');
    github.allow(github.user('cole'), REPO, 'push');
    const [mel, cole, gus] = [await signIn('mel'), await signIn('cole'), await signIn('gus')];

    const refusals = [];
    for (const reader of [mel, cole, gus]) {
      const res = await reader.request('/api/jobs/j1/model-key');
      refusals.push([res.status, ((await res.json()) as { error: string }).error]);
    }
    expect(refusals).toEqual([
      [403, 'only an admin of acme may do this'],
      [403, 'only members of acme may do this, and you are an outside collaborator'],
      [404, 'no job j1'],
    ]);
    expect(await (await operator('/api/jobs/j1/model-key')).json()).toMatchObject({ key: { label: 'Team key' } });

    const { rows } = await pool.query<{ key_id: string }>(`SELECT key_id FROM corellia_jobs WHERE id = 'j1'`);
    const shown = JSON.stringify([await mel.json('/api/jobs/j1'), await cole.json('/api/jobs'), await boss.json('/api/jobs/j1'), await keyOf('j1')]);
    expect(shown).toContain('"jobId":"j1"');
    for (const hidden of [KEY, rows[0]!.key_id]) expect(shown).not.toContain(hidden);
    expect(JSON.stringify([await mel.json('/api/jobs/j1'), await cole.json('/api/jobs')])).not.toMatch(/Team key|7f3a|keySource|key_source/);
  });

  it("does not name a key that belongs to another org, whatever a job's row says", async () => {
    await save(KEY, 'Team key');
    await run('j1');
    await console_.pool.query(`UPDATE corellia_org_keys SET org_id = 'another-org'`);
    expect(await keyOf('j1')).toEqual({ source: 'org', key: null, gone: true });
  });
});
