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
    keySource: null,
  };
}

/** GitHub's token endpoint: hands out numbered tokens good for an hour, or answers `status`. */
export function fakeGitHub(now: () => number) {
  const calls: Array<{ url: string; body: { repositories?: string[] }; issuer: string }> = [];
  const github = {
    calls,
    status: 201,
    message: 'no',
    fetchImpl: (async (url: string, init: RequestInit) => {
      const jwt = (init.headers as Record<string, string>)['authorization']!.replace('Bearer ', '');
      const claims = JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { iss: string };
      calls.push({ url, body: JSON.parse(String(init.body)) as { repositories?: string[] }, issuer: claims.iss });
      const body =
        github.status === 201
          ? { token: `ghs_minted${calls.length}`, expires_at: new Date(now() + 3_600_000).toISOString() }
          : { message: github.message };
      return new Response(JSON.stringify(body), { status: github.status });
    }) as unknown as typeof fetch,
  };
  return github;
}
