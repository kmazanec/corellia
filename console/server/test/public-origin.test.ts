import type { Context } from 'hono';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { originResolver, parsePublicUrl, safeReturnPath } from '../src/identity/public-origin.js';
import { parseRepoSlug } from '../src/identity/repo-slug.js';

/** The origin the resolver settles on for one request from `peer`. */
async function resolve(opts: { publicUrl?: string; peer?: string; url?: string; headers?: Record<string, string> }): Promise<string> {
  const originOf = originResolver(opts.publicUrl, (_c: Context) => opts.peer);
  const app = new Hono().get('*', (c) => c.text(originOf(c)));
  return (await app.request(opts.url ?? 'http://10.0.0.5:8090/', { headers: opts.headers ?? {} })).text();
}

const forwarded = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'corellia.example.com' };

describe('the console origin', () => {
  it('is CORELLIA_PUBLIC_URL when set, whatever a request claims', async () => {
    expect(await resolve({ publicUrl: 'https://real.example.com/', peer: '127.0.0.1', headers: forwarded })).toBe('https://real.example.com');
  });

  it('believes X-Forwarded-* from loopback only', async () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect(await resolve({ peer, headers: forwarded })).toBe('https://corellia.example.com');
    for (const peer of ['172.18.0.1', '203.0.113.9', '::ffff:10.0.0.1', undefined]) {
      expect(await resolve({ ...(peer ? { peer } : {}), headers: forwarded })).toBe('http://10.0.0.5:8090');
    }
  });

  it('takes the nearest hop of a forwarded list and ignores a malformed one', async () => {
    const spoofed = { 'x-forwarded-proto': 'javascript, https', 'x-forwarded-host': 'evil.example, corellia.example.com' };
    expect(await resolve({ peer: '127.0.0.1', headers: spoofed })).toBe('https://corellia.example.com');
    expect(await resolve({ peer: '127.0.0.1', headers: { 'x-forwarded-host': 'evil.example/path?' } })).toBe('http://10.0.0.5:8090');
  });

  it('refuses a public URL that is not a bare https origin', () => {
    expect(parsePublicUrl('http://localhost:8090')).toBe('http://localhost:8090');
    for (const bad of ['http://corellia.example.com', 'https://corellia.example.com/console', 'https://u:p@corellia.example.com', 'ftp://x', 'corellia']) {
      expect(() => parsePublicUrl(bad), bad).toThrow(/CORELLIA_PUBLIC_URL/);
    }
  });
});

describe('the path to land on after sign-in', () => {
  it('stays on this console', () => {
    expect(safeReturnPath('/jobs/a-1?tab=tree#g')).toBe('/jobs/a-1?tab=tree#g');
    const elsewhere = ['//evil.example', '/\\evil.example', '\\\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/a/..//evil.example', '/\t/evil.example', '/api/auth/login', '/x/../api/jobs', '', undefined];
    for (const raw of elsewhere) expect(safeReturnPath(raw), String(raw)).toBe('/');
  });
});

describe('repo slugs', () => {
  it('accepts only owner/name, with nothing that could reach another API path', () => {
    expect(parseRepoSlug('acme/widgets.js')).toEqual({ owner: 'acme', name: 'widgets.js' });
    const crafted = ['acme', 'acme/', '/widgets', 'acme/widgets/issues', 'acme/..', 'acme/.', '../acme/widgets', 'acme/wid%2Fgets', 'acme/widgets?x=1', 'acme/widgets#', 'acme/ widgets', 'acme/widgets\n', 'acmé/widgets'];
    for (const raw of crafted) expect(parseRepoSlug(raw), JSON.stringify(raw)).toBeNull();
  });
});
