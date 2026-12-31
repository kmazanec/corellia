/** What a commission needs before it is queued: an enabled repo, a model key its org may spend, and room under its spend caps. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DB_URL, MINUTE, openConsole, type Browser, type ConsoleHarness } from './console-harness.js';

const KEY = 'sk-or-v1-acme-pays-for-its-own-jobs';

describe.skipIf(!DB_URL)('the commission gate', () => {
  let console_: ConsoleHarness;
  let acme: string;
  let installation: number;
  let ada: Browser;

  beforeEach(async () => {
    console_ = await openConsole('gate');
    const { github, signIn, ready } = console_;
    const org = github.org('acme');
    acme = String(org.id);
    installation = github.install(org, ['widgets', 'gadgets']);
    for (const repo of ['acme/widgets', 'acme/gadgets']) github.allow(github.user('ada'), repo, 'admin');
    github.setRole(github.user('ada'), org, 'admin');
    await ready('acme/widgets');
    ada = await signIn('ada');
  });
  afterEach(async () => {
    await console_.close();
  });

  const commission = (over: object = {}) =>
    ada.request('/api/jobs', { method: 'POST', body: { title: 'Add rate limiting', description: 'Throttle the ingress', scope: ['src/new'], repo: 'acme/widgets', ...over } });
  const refusal = async (over?: object) => {
    const res = await commission(over);
    expect(res.status).toBe(422);
    return ((await res.json()) as { error: string }).error;
  };
  const queued = async (over?: object) => {
    const res = await commission(over);
    expect(res.status, await res.clone().text()).toBe(201);
    const { job } = (await res.json()) as { job: { jobId: string } };
    return (await console_.queue.get(job.jobId))!;
  };
  const setKey = (key: string, provider = 'openrouter') => ada.request(`/api/orgs/${acme}/model-keys/${provider}`, { method: 'PUT', body: { key } });

  describe('the model key', () => {
    beforeEach(async () => {
      await console_.identity.modelKeys.allowHouseKey(acme, false);
    });

    it('refuses an org with no key and no grant, saying who can fix it', async () => {
      expect(await refusal()).toMatch(/acme has no model API key: an admin of acme can add an OpenRouter key.*or a factory admin can let the org use the factory's key/);
      expect(await console_.queue.list()).toEqual([]);
    });

    it("runs on the org's own key, and never falls back when that one cannot run a job", async () => {
      const { providers, identity } = console_;
      await setKey(providers.issue('sk-ant-only-one-provider'), 'anthropic');
      await identity.modelKeys.allowHouseKey(acme, true);
      expect(await refusal()).toMatch(/not the OpenRouter key every job needs: an admin of acme/);
      await setKey(providers.issue(KEY));
      await queued();
    });

    it('refuses a key its provider has since condemned, and takes it again once it works', async () => {
      const { providers, advance } = console_;
      await setKey(providers.issue(KEY));
      const asked = providers.asked.length;
      await queued();
      expect(providers.asked).toHaveLength(asked); // Just checked, so not asked about again.

      providers.issue(KEY, 'at-its-limit');
      advance(6 * MINUTE);
      expect(await refusal()).toMatch(/acme's OpenRouter API key cannot be used, because OpenRouter says it has no credit left: an admin of acme can replace it/);
      expect(await ada.json(`/api/orgs/${acme}/model-keys`)).toMatchObject({ keys: [{ status: 'out-of-credit' }] });

      providers.issue(KEY, 'works');
      await queued();
    });

    it("keeps to the provider's last answer while it cannot be asked", async () => {
      const { providers, advance } = console_;
      await setKey(providers.issue(KEY));
      providers.outage = () => new Response('', { status: 503 });
      advance(6 * MINUTE);
      await queued();

      providers.outage = null;
      providers.issue(KEY, 'unknown-key');
      await refusal();
      providers.outage = () => new Response('', { status: 503 });
      expect(await refusal()).toMatch(/says it is invalid or revoked/);
    });

    it('says so when the sealing key has changed under a stored key', async () => {
      await setKey(console_.providers.issue(KEY));
      await console_.pool.query(`UPDATE corellia_org_keys SET key_sealed = 'v1.sealed-with-another-key'`);
      console_.advance(6 * MINUTE);
      expect(await refusal()).toMatch(/can no longer be opened.*an admin of acme can replace it/);
    });

    it('holds an answer back too, so a parked job does not resume with nothing to run on', async () => {
      await console_.job('waiting', 'acme/widgets', acme);
      await console_.pool.query(`UPDATE corellia_jobs SET state = 'parked', updated_at = updated_at + 1 WHERE id = 'waiting'`);
      await console_.model.sync();
      const answer = () => ada.request('/api/jobs/waiting/answer', { method: 'POST', body: { answer: 'yes' } });
      expect((await answer()).status).toBe(422);
      expect(await console_.queue.get('waiting')).toMatchObject({ state: 'parked' });
      await console_.identity.modelKeys.allowHouseKey(acme, true);
      expect((await answer()).status).toBe(200);
    });
  });

  describe('the spend caps', () => {
    it("refuses what they could never fund, counting the repo's own ceiling", async () => {
      const { identity, github } = console_;
      await identity.spendCaps.capOrg(acme, { capUsd: 5, by: 'ada' });
      expect(await refusal({ spendCeilingUsd: 6 })).toMatch(/^acme's spend cap cannot fund this job: \$0\.00 of \$5\.00 spent this month, and the job may cost up to \$6\.00\. An admin of acme can raise it\.$/);
      await identity.repos.configure('acme/widgets', { ceilingUsd: 8 }, 'ada');
      expect(await refusal()).toMatch(/may cost up to \$8\.00/);
      await queued({ spendCeilingUsd: 5 });

      await identity.spendCaps.capUser(acme, String(github.user('ada').id), { capUsd: 1, by: 'ada' });
      expect(await refusal({ spendCeilingUsd: 2 })).toMatch(/ada's spend cap in acme cannot fund this job/);
      await identity.spendCaps.capUser(acme, String(github.user('ada').id), { capUsd: null, by: 'ada' });
      await identity.spendCaps.capHouse(acme, { capUsd: 0, by: 'operator token' });
      expect(await refusal({ spendCeilingUsd: 2 })).toMatch(/what acme spends on the factory's model key.*A factory admin can raise it/);
    });

    it('queues what only has to wait for running jobs, and the queue says so', async () => {
      const { identity, link } = console_;
      await identity.spendCaps.capOrg(acme, { capUsd: 5, by: 'ada' });
      await link.register({ id: 'w1', repos: ['acme/widgets'], host: 'box' });
      await queued({ spendCeilingUsd: 4, scope: ['src/a'] });
      await link.claim('w1', ['acme/widgets']);
      const waiting = await queued({ spendCeilingUsd: 4, scope: ['src/b'] });
      expect(await link.holds()).toMatchObject([{ jobId: waiting.id, reason: 'spend-cap', detail: expect.stringMatching(/\$4\.00 held by running jobs/) as string }]);
    });
  });

  describe('the repo', () => {
    it('must be enabled, whether or not a worker serves it', async () => {
      const { link, ready } = console_;
      await link.register({ id: 'w1', repos: ['acme/gadgets'], host: 'box' });
      expect(await refusal({ repo: 'acme/gadgets' })).toMatch(/acme\/gadgets is not enabled: an admin of the repo and its org can enable it/);
      await link.deregister('w1');
      await ready('acme/gadgets');
      expect(await queued({ repo: 'ACME/Gadgets' })).toMatchObject({ repo: 'acme/gadgets', orgId: acme });
    });

    it('takes nothing while disabled, or once the App has lost it', async () => {
      const { github, identity } = console_;
      await identity.repos.disable('acme/widgets', 'ada');
      expect(await refusal()).toMatch(/acme\/widgets is disabled/);
      await console_.ready('acme/widgets');

      github.select(installation, ['acme/gadgets']);
      await identity.sync();
      github.select(installation, ['acme/gadgets', 'acme/widgets']);
      expect(await refusal()).toMatch(/dropped because the App lost access to it: an admin of the repo and its org can enable it again/);
    });

    it("does not pass a registered repo off as the operator's own once no installation covers it", async () => {
      const { github, link, operator } = console_;
      await link.register({ id: 'w1', repos: ['acme/widgets'], host: 'box' });
      github.uninstall(installation);
      const res = await operator('/api/jobs', { method: 'POST', body: { title: 'By script', description: 'x', repo: 'acme/widgets' } });
      expect(res.status).toBe(422);
      expect(await res.text()).toMatch(/no longer installed on acme\/widgets/);
    });

    it('caps what one job may spend, and is the default when none is asked for', async () => {
      await console_.identity.repos.configure('acme/widgets', { ceilingUsd: 8 }, 'ada');
      expect((await queued()).input.spendCeilingUsd).toBe(8);
      expect((await queued({ spendCeilingUsd: 3 })).input.spendCeilingUsd).toBe(3);
      expect(await refusal({ spendCeilingUsd: 9 })).toBe('acme/widgets allows at most $8 a job');
    });

    it('decides what the job may execute, and the commission cannot', async () => {
      const declaredScripts = { test: 'npm-script:test' };
      const declaredCaptures = { health: { kind: 'drive-endpoint' as const, startScript: 'test', port: 3000, method: 'GET' as const, path: '/health', outputPath: 'out/health.txt' } };
      await console_.identity.repos.configure('acme/widgets', { declaredScripts, declaredCaptures }, 'ada');
      const smuggled = { declaredScripts: { test: 'make:steal' }, declaredCaptures: {}, spec: { declaredScripts: { x: 'make:steal' } } };
      const { input } = await queued(smuggled);
      expect(input).toMatchObject({ declaredScripts, declaredCaptures });
      expect(JSON.stringify(input)).not.toContain('steal');
    });
  });
});
