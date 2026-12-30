/**
 * Installation tokens for one repo at a time, minted on demand and reused until
 * shortly before they expire.
 */

import type { GitCredential } from '../contract/credentials.js';
import { GitHubApiError, JOB_TOKEN_PERMISSIONS, mintRepoToken, type GitHubAppKey, type RepoTokenPermissions } from './github-app.js';

/**
 * How long before expiry a token counts as spent. Longer than any single push
 * or API call, so a token handed out never dies in use.
 */
export const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;

const RETRY_DELAY_MS = 1_000;

export interface RepoTokensOptions {
  /** The App to act as. Asked for each mint, so a replaced key takes effect at once. */
  appKey: () => Promise<GitHubAppKey>;
  /** What the tokens may do; a job's permissions by default. */
  permissions?: RepoTokenPermissions;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export function isSpent(credential: GitCredential, now: number): boolean {
  return credential.expiresAt - now <= TOKEN_REFRESH_MARGIN_MS;
}

export class RepoTokens {
  readonly #o: Required<RepoTokensOptions>;
  readonly #cache = new Map<string, GitCredential>();

  constructor(opts: RepoTokensOptions) {
    this.#o = {
      permissions: JOB_TOKEN_PERMISSIONS,
      fetchImpl: fetch,
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      ...opts,
    };
  }

  /** A token for `repo`, or null when GitHub says the installation does not cover it. */
  async tokenFor(installationId: number, repo: string): Promise<GitCredential | null> {
    const cacheKey = `${installationId}:${repo}`;
    const cached = this.#cache.get(cacheKey);
    if (cached && !isSpent(cached, this.#o.now())) return cached;
    this.#cache.delete(cacheKey);

    const key = await this.#o.appKey();
    try {
      const minted = await this.#mint(key, installationId, repo);
      this.#cache.set(cacheKey, minted);
      return minted;
    } catch (err) {
      if (isNotGranted(err)) return null;
      throw err;
    }
  }

  /** Mint, with one more try when GitHub or the network was at fault: short enough to stay inside a job's lease. */
  async #mint(key: GitHubAppKey, installationId: number, repo: string): Promise<GitCredential> {
    const { fetchImpl, now, sleep, permissions } = this.#o;
    try {
      return await mintRepoToken(key, installationId, repo, { fetchImpl, now, permissions });
    } catch (err) {
      if (err instanceof GitHubApiError && err.status < 500 && !isRateLimited(err)) throw err;
      await sleep(RETRY_DELAY_MS);
      return mintRepoToken(key, installationId, repo, { fetchImpl, now, permissions });
    }
  }
}

/** Suspended (403), uninstalled (404), or a repo or permission outside the grant (422). */
function isNotGranted(err: unknown): boolean {
  return err instanceof GitHubApiError && [403, 404, 422].includes(err.status) && !isRateLimited(err);
}

function isRateLimited(err: GitHubApiError): boolean {
  return err.status === 429 || (err.status === 403 && /rate limit/i.test(err.message));
}
