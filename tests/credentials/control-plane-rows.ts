/** Rows the console would have written, for suites that read them back as a worker does. */

import { generateKeyPairSync, randomBytes } from 'node:crypto';
import type pg from 'pg';

import type { JobRecord } from '../../src/contract/jobs.js';
import { createSecretBox } from '../../src/credentials/secret-box.js';

export const BOX = createSecretBox(randomBytes(32).toString('base64'));

export const APP_KEY = {
  appId: '4242',
  privateKey: generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  }).privateKey,
};

export async function putOrg(
  pool: pg.Pool,
  org: { id: string; login: string; installationId?: number; status?: string; houseKeyAllowed?: boolean },
): Promise<void> {
  await pool.query(
    `INSERT INTO corellia_orgs (id, login, account_type, installation_id, status, house_key_allowed, created_at, updated_at)
     VALUES ($1, $2, 'Organization', $3, $4, $5, 0, 0)
     ON CONFLICT (id) DO UPDATE SET status = $4, house_key_allowed = $5`,
    [org.id, org.login, org.installationId ?? 7, org.status ?? 'active', org.houseKeyAllowed ?? false],
  );
}

export async function putOrgKey(pool: pg.Pool, orgId: string, provider: string, key: string, sealedFor = orgId): Promise<void> {
  await pool.query(
    `INSERT INTO corellia_org_keys (org_id, provider, key_id, key_sealed, last4, set_by, set_at)
     VALUES ($1, $2, $3, $4, $5, 'u1', 0)`,
    [orgId, provider, `key-${orgId}-${provider}`, BOX.seal(key, `org-key:${sealedFor}:${provider}`), key.slice(-4)],
  );
}

/** An org set up to pay for the house key, up to a high cap, unless `over` says otherwise. */
export async function putBilling(pool: pg.Pool, orgId: string, over: { enabled?: boolean; status?: 'unset' | 'ready' | 'stopped' } = {}): Promise<void> {
  await pool.query("INSERT INTO corellia_spend_caps (org_id, scope, cap_micros, set_by, set_at) VALUES ($1, 'org', 1000000000, 'ada', 0) ON CONFLICT DO NOTHING", [orgId]);
  await pool.query('INSERT INTO corellia_billing (enabled, markup_bps) VALUES ($1, 2000) ON CONFLICT (id) DO UPDATE SET enabled = $1', [over.enabled ?? true]);
  await pool.query(
    `INSERT INTO corellia_org_billing (org_id, reference, customer_id, status, status_reason, markup_bps, agreed_by, agreed_at)
     VALUES ($1, 'ref', 'cus_acme', $2, 'its last invoice is unpaid', 2000, 'ada', 0)
     ON CONFLICT (org_id) DO UPDATE SET status = $2`,
    [orgId, over.status ?? 'ready'],
  );
}

export async function putApp(pool: pg.Pool, appId: string): Promise<void> {
  await pool.query(
    `INSERT INTO corellia_github_app (app_id, slug, name, owner_login, client_id, client_secret_sealed, private_key_sealed, created_at)
     VALUES ($1, 'corellia', 'Corellia', 'acme', 'cid', 'unused', $2, 0)`,
    [appId, BOX.seal(APP_KEY.privateKey, 'github-app:private-key')],
  );
}

export function jobFor(orgId: string | null, repo = 'acme/widgets'): JobRecord {
  return {
    id: 'job-1',
    repo,
    repoId: null,
    title: 'Job',
    input: { id: 'job-1', title: 'Job', spec: {}, scope: ['src/'], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 } },
    state: 'running',
    createdAt: 0,
    updatedAt: 0,
    workerId: 'w1',
    affinityWorkerId: null,
    leaseUntil: null,
    attempts: 1,
    brief: null,
    answer: null,
    answeredBy: null,
    detail: null,
    kind: 'product',
    orgId,
    commissionedBy: null,
    commissionedById: null,
    keySource: null,
    keyId: null,
  };
}

interface MintRequest {
  repositories?: string[];
  repository_ids?: number[];
}

/** GitHub's token endpoint: hands out numbered tokens good for an hour, or answers `status`. */
export function fakeGitHub(now: () => number) {
  const calls: Array<{ url: string; body: MintRequest; issuer: string }> = [];
  const github = {
    calls,
    status: 201,
    message: 'no',
    fetchImpl: (async (url: string, init: RequestInit) => {
      const jwt = (init.headers as Record<string, string>)['authorization']!.replace('Bearer ', '');
      const claims = JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { iss: string };
      calls.push({ url, body: JSON.parse(String(init.body)) as MintRequest, issuer: claims.iss });
      const body =
        github.status === 201
          ? { token: `ghs_minted${calls.length}`, expires_at: new Date(now() + 3_600_000).toISOString() }
          : { message: github.message };
      return new Response(JSON.stringify(body), { status: github.status });
    }) as unknown as typeof fetch,
  };
  return github;
}
