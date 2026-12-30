/** Requires a live Postgres (DATABASE_URL); the suite is skipped without one. */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';

import { PgCredentialProvider, type PgCredentialProviderOptions } from '../../src/credentials/pg-credential-provider.js';
import { CredentialRefusal } from '../../src/credentials/refusal.js';
import { TOKEN_REFRESH_MARGIN_MS } from '../../src/credentials/repo-tokens.js';
import { ensureControlPlaneSchema } from '../../src/substrate/control-plane-schema.js';
import { isolatedPool } from '../substrate/pg-schema.js';
import { APP_KEY, BOX, fakeGitHub, jobFor, putApp, putBilling, putOrg, putOrgKey } from './control-plane-rows.js';

const DB_URL = process.env['DATABASE_URL'];
const HOUSE = { OPENROUTER_API_KEY: 'sk-or-house' };

describe.skipIf(!DB_URL)('PgCredentialProvider', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;
  let now: number;
  let github: ReturnType<typeof fakeGitHub>;

  beforeAll(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'credprovider'));
    await ensureControlPlaneSchema(pool);
  });
  afterAll(async () => {
    await drop?.();
  });
  beforeEach(async () => {
    await pool.query('TRUNCATE corellia_orgs, corellia_org_keys, corellia_github_app, corellia_billing, corellia_org_billing, corellia_spend_caps');
    now = Date.parse('2026-01-01T00:00:00Z');
    github = fakeGitHub(() => now);
  });

  function provider(over: Partial<PgCredentialProviderOptions> = {}): PgCredentialProvider {
    return new PgCredentialProvider({
      pool,
      box: BOX,
      hostAppKey: APP_KEY,
      houseKeys: HOUSE,
      fetchImpl: github.fetchImpl,
      now: () => now,
      sleep: async () => {},
      ...over,
    });
  }

  const refusalOf = async (p: Promise<unknown>): Promise<string> => {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(CredentialRefusal);
    return (err as Error).message;
  };

  describe('whose model key a job runs on', () => {
    it("is the org's own, even when the house key is allowed", async () => {
      await putOrg(pool, { id: '1', login: 'acme', houseKeyAllowed: true });
      await putOrgKey(pool, '1', 'openrouter', 'sk-or-acme');
      await putOrgKey(pool, '1', 'anthropic', 'sk-ant-acme');
      expect((await provider().forJob(jobFor('1'))).model).toEqual({
        source: 'org',
        keyId: 'key-1-openrouter',
        env: { OPENROUTER_API_KEY: 'sk-or-acme', ANTHROPIC_API_KEY: 'sk-ant-acme' },
      });
    });

    it("is the house's when the org has none and a factory admin allowed it", async () => {
      await putOrg(pool, { id: '1', login: 'acme', houseKeyAllowed: true });
      expect((await provider().forJob(jobFor('1'))).model).toEqual({ source: 'house', keyId: null, env: HOUSE });
    });

    it('is nobody\'s otherwise: the job may not run, and the reason says what to do', async () => {
      await putOrg(pool, { id: '1', login: 'acme' });
      const reason = await refusalOf(provider().forJob(jobFor('1')));
      expect(reason).toMatch(/acme has no model API key.*org's settings.*factory admin/);
      expect(github.calls).toHaveLength(0);
    });

    it('never moves to the house key because the org key is unusable', async () => {
      await putOrg(pool, { id: '1', login: 'acme', houseKeyAllowed: true });
      await putOrgKey(pool, '1', 'anthropic', 'sk-ant-acme');
      expect(await refusalOf(provider().forJob(jobFor('1')))).toMatch(/not the OpenRouter key every job needs/);

      await pool.query('TRUNCATE corellia_org_keys');
      await putOrgKey(pool, '1', 'openrouter', 'sk-or-other', 'another-org');
      expect(await refusalOf(provider().forJob(jobFor('1')))).toMatch(/acme's openrouter API key could not be opened/);
      expect(await refusalOf(provider({ box: null }).forJob(jobFor('1')))).toMatch(/CORELLIA_SECRET_KEY/);
    });

    it("is the house's at the org's expense when it is set up to pay, and is then the one key that reports its cost", async () => {
      await putOrg(pool, { id: '1', login: 'acme' });
      await putBilling(pool, '1');
      const houseKeys = { ...HOUSE, ANTHROPIC_API_KEY: 'sk-ant-house' };
      expect((await provider({ houseKeys }).forJob(jobFor('1'))).model).toEqual({
        source: 'house',
        keyId: null,
        env: HOUSE,
        billed: { customerId: 'cus_acme', markupBps: 2_000 },
      });
    });

    it('is never paid for by an org the operator lets run for free, or one with a key of its own', async () => {
      await putBilling(pool, '1');
      await putOrg(pool, { id: '1', login: 'acme', houseKeyAllowed: true });
      expect((await provider().forJob(jobFor('1'))).model).toEqual({ source: 'house', keyId: null, env: HOUSE });
      await putOrg(pool, { id: '1', login: 'acme' });
      await putOrgKey(pool, '1', 'openrouter', 'sk-or-acme');
      expect((await provider().forJob(jobFor('1'))).model).toMatchObject({ source: 'org' });
      expect((await provider().forJob(jobFor('1'))).model).not.toHaveProperty('billed');
    });

    it('is nobody\'s once the org cannot pay, its bill has no limit, or the host has stopped taking payments', async () => {
      await putOrg(pool, { id: '1', login: 'acme' });
      await putBilling(pool, '1');
      await pool.query('DELETE FROM corellia_spend_caps');
      expect(await refusalOf(provider().forJob(jobFor('1')))).toMatch(/acme pays for the factory's model key, but it has no spend cap: an admin of acme/);
      await putBilling(pool, '1', { status: 'stopped' });
      expect(await refusalOf(provider().forJob(jobFor('1')))).toMatch(/acme pays for the factory's model key, but its last invoice is unpaid: an admin of acme/);
      await putBilling(pool, '1', { status: 'unset' });
      expect(await refusalOf(provider().forJob(jobFor('1')))).toMatch(/can add an OpenRouter key or a payment method/);
      await putBilling(pool, '1', { enabled: false });
      expect(await refusalOf(provider().forJob(jobFor('1')))).toMatch(/can add an OpenRouter key in the org's settings/);
    });

    it("is the process's own for a job with no org", async () => {
      expect(await provider().forJob(jobFor(null))).toEqual({ git: null, model: null });
      expect(github.calls).toHaveLength(0);
    });
  });

  describe('the GitHub token', () => {
    beforeEach(() => putOrg(pool, { id: '1', login: 'Acme', installationId: 99, houseKeyAllowed: true }));

    it("is minted from the org's installation for the job's repo, and reused until it nears expiry", async () => {
      const p = provider();
      const first = (await p.forJob(jobFor('1'))).git;
      expect(first).toEqual({ token: 'ghs_minted1', expiresAt: now + 3_600_000 });
      expect(github.calls[0]).toMatchObject({
        url: 'https://api.github.com/app/installations/99/access_tokens',
        body: { repositories: ['widgets'] },
      });

      now += 3_600_000 - TOKEN_REFRESH_MARGIN_MS - 1;
      expect(await p.gitFor(jobFor('1'))).toEqual(first);
      now += 1;
      expect((await p.gitFor(jobFor('1')))?.token).toBe('ghs_minted2');
    });

    it('is for the very repo the job was queued for, whichever repo has the name now', async () => {
      const p = provider();
      const tokenFor = async (repoId: string) => (await p.gitFor({ ...jobFor('1'), repoId }))?.token;
      expect([await tokenFor('42'), await tokenFor('43'), await tokenFor('42')]).toEqual(['ghs_minted1', 'ghs_minted2', 'ghs_minted1']);
      expect(github.calls.map((c) => c.body)).toMatchObject([{ repository_ids: [42] }, { repository_ids: [43] }]);
      expect(github.calls[0]!.body).not.toHaveProperty('repositories');
    });

    it('is never minted for a repo of another account', async () => {
      expect(await refusalOf(provider().forJob(jobFor('1', 'other/widgets')))).toMatch(/does not belong to Acme/);
      expect(await provider().gitFor(jobFor('1', 'other/widgets'))).toBeNull();
      expect(github.calls).toHaveLength(0);
    });

    it('stops with the installation: refused at claim, null for a job under way', async () => {
      const p = provider();
      await p.forJob(jobFor('1'));
      await putOrg(pool, { id: '1', login: 'Acme', status: 'suspended', houseKeyAllowed: true });
      expect(await p.gitFor(jobFor('1'))).toBeNull();
      expect(await refusalOf(p.forJob(jobFor('1')))).toMatch(/suspended for Acme/);
    });

    it('stops when GitHub no longer covers the repo', async () => {
      github.status = 422;
      expect(await refusalOf(provider().forJob(jobFor('1')))).toMatch(/no access to acme\/widgets/);
      expect(await provider().gitFor(jobFor('1'))).toBeNull();
    });

    it('is tried twice when GitHub is at fault, and a second failure is not taken for a revocation', async () => {
      github.status = 503;
      await expect(provider().gitFor(jobFor('1'))).rejects.toThrow(/503/);
      expect(github.calls).toHaveLength(2);
    });

    it("uses the host's App key over the stored one, and the stored one without it", async () => {
      await putApp(pool, '777');
      await provider().forJob(jobFor('1'));
      await provider({ hostAppKey: null }).forJob(jobFor('1'));
      expect(github.calls.map((c) => c.issuer)).toEqual(['4242', '777']);
    });

    it('needs an App from somewhere', async () => {
      expect(await refusalOf(provider({ hostAppKey: null }).forJob(jobFor('1')))).toMatch(/no GitHub App/);
    });
  });
});
