import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { GitHubApiError, githubRequest, isRateLimited, mintRepoToken, signAppJwt } from '../../src/credentials/github-app.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
});
const KEY = { appId: '4242', privateKey };
const NOW = Date.parse('2026-01-01T00:00:00Z');

function answering(status: number, body: unknown): { fetchImpl: typeof fetch; calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe('GitHub App credentials', () => {
  it('signs a JWT GitHub can verify, short-lived and issued by the App', () => {
    const [header, payload, signature] = signAppJwt(KEY, NOW).split('.') as [string, string, string];
    expect(createVerify('RSA-SHA256').update(`${header}.${payload}`).verify(publicKey, signature, 'base64url')).toBe(true);
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { iat: number; exp: number; iss: string };
    expect(claims.iss).toBe('4242');
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
  });

  it('asks for a token on exactly one repo', async () => {
    const { fetchImpl, calls } = answering(201, { token: 'ghs_x', expires_at: '2026-01-01T01:00:00Z' });
    const credential = await mintRepoToken(KEY, 7, { repo: 'acme/widgets', repoId: null }, { fetchImpl, now: () => NOW });
    expect(credential).toEqual({ token: 'ghs_x', expiresAt: Date.parse('2026-01-01T01:00:00Z') });
    expect(calls[0]!.url).toBe('https://api.github.com/app/installations/7/access_tokens');
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ repositories: ['widgets'] });
  });

  it('reports a refusal without echoing the credential', async () => {
    const { fetchImpl } = answering(403, { message: 'This installation has been suspended' });
    const err = await mintRepoToken(KEY, 7, { repo: 'acme/widgets', repoId: null }, { fetchImpl }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubApiError);
    expect((err as GitHubApiError).status).toBe(403);
    expect(String(err)).toContain('suspended');
    expect(String(err)).not.toContain('Bearer');
  });

  it.each([
    ['for how long to wait', 403, { 'retry-after': '90', 'x-ratelimit-remaining': '12', 'x-ratelimit-reset': '1767225600' }, { forMs: 90_000 }, true],
    ['when its hour is over', 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1767225600' }, { untilMs: NOW }, true],
    ['too many without a time', 429, {}, {}, true],
    ['no, with calls to spare', 403, { 'x-ratelimit-remaining': '12', 'x-ratelimit-reset': '1767225600' }, {}, false],
  ] as const)('tells a refusal for its rate from any other: %s', async (_label, status, headers, wait, isLimit) => {
    const fetchImpl = (async () => new Response('{}', { status, headers })) as unknown as typeof fetch;
    const err = (await githubRequest({ path: '/repos', token: 't', operation: 'ask' }, fetchImpl).catch((e: unknown) => e)) as GitHubApiError;
    expect(err.wait).toEqual(wait);
    expect(isRateLimited(err)).toBe(isLimit);
  });

  it('refuses a slug that names no repo', async () => {
    await expect(mintRepoToken(KEY, 7, { repo: 'acme', repoId: null }, {})).rejects.toThrow(/owner\/name/);
  });
});
