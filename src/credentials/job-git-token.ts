/**
 * The GitHub token a job's PR tools push with: the one it was claimed with,
 * replaced as it nears expiry so a job can outlive its first token.
 */

import type { GitCredential } from '../contract/credentials.js';
import type { GitTokenSource } from '../engine/git-token.js';
import { credentialFailureReason } from './refusal.js';
import { isSpent } from './repo-tokens.js';

export function jobGitToken(opts: {
  /** The job's repo, `owner/name`. */
  repo: string;
  claimed: GitCredential;
  /** A fresh credential, or null once the repo is no longer granted. */
  refresh: () => Promise<GitCredential | null>;
  now?: () => number;
}): GitTokenSource {
  const now = opts.now ?? (() => Date.now());
  let held: GitCredential | null = opts.claimed;

  return {
    repo: opts.repo,
    async token() {
      if (held !== null && isSpent(held, now())) {
        try {
          held = await opts.refresh();
        } catch (err) {
          // The token in hand still works for its last minutes; only then is a failed refresh fatal.
          if (held !== null && held.expiresAt > now()) return { ok: true, token: held.token };
          return { ok: false, reason: credentialFailureReason(err) };
        }
      }
      return held === null
        ? { ok: false, reason: `the factory's access to ${opts.repo} was withdrawn on GitHub; nothing more can be pushed for this job` }
        : { ok: true, token: held.token };
    },
  };
}
