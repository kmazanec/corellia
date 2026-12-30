import { describe, expect, it } from 'vitest';

import type { GitCredential } from '../../src/contract/credentials.js';
import { jobGitToken } from '../../src/credentials/job-git-token.js';
import { TOKEN_REFRESH_MARGIN_MS } from '../../src/credentials/repo-tokens.js';

const HOUR = 3_600_000;

function source(refresh: () => Promise<GitCredential | null>) {
  let now = 0;
  let refreshes = 0;
  const git = jobGitToken({
    repo: 'acme/widgets',
    claimed: { token: 'first', expiresAt: HOUR },
    refresh: () => {
      refreshes += 1;
      return refresh();
    },
    now: () => now,
  });
  return { git, at: (ms: number) => (now = ms), refreshes: () => refreshes };
}

describe('jobGitToken', () => {
  it('uses the token the job was claimed with, and a fresh one near its expiry', async () => {
    const { git, at, refreshes } = source(async () => ({ token: 'second', expiresAt: 2 * HOUR }));
    expect(await git.token()).toEqual({ ok: true, token: 'first' });
    expect(refreshes()).toBe(0);
    at(HOUR - TOKEN_REFRESH_MARGIN_MS);
    expect(await git.token()).toEqual({ ok: true, token: 'second' });
    expect(await git.token()).toEqual({ ok: true, token: 'second' });
    expect(refreshes()).toBe(1);
  });

  it('stops for good once access is withdrawn', async () => {
    const { git, at, refreshes } = source(async () => null);
    at(HOUR - 1);
    expect(await git.token()).toEqual({ ok: false, reason: expect.stringContaining('access to acme/widgets was withdrawn') as string });
    expect((await git.token()).ok).toBe(false);
    expect(refreshes()).toBe(1);
  });

  it('rides out a failed refresh while the token in hand still works', async () => {
    const { git, at } = source(async () => {
      throw Object.assign(new Error('secret detail'), { code: 'ETIMEDOUT' });
    });
    at(HOUR - 1);
    expect(await git.token()).toEqual({ ok: true, token: 'first' });
    at(HOUR);
    const spent = await git.token();
    expect(spent).toEqual({ ok: false, reason: expect.stringContaining('ETIMEDOUT') as string });
    expect(JSON.stringify(spent)).not.toContain('secret detail');
  });
});
