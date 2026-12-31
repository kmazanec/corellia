/** Assembles the control plane's part in seeing pull requests through (ADR-066). */

import type pg from 'pg';

import { PullRequestFollower } from './pull-request-follower.js';
import { PullRequestReader } from './pull-request-reader.js';
import { PullRequestWatch } from './pull-request-watch.js';
import { PullRequestTokens, type GitHubAccess } from './repo-reads.js';
import { StuckNotices } from './stuck-notice.js';

export function followPullRequests(deps: {
  pool: pg.Pool;
  access: GitHubAccess;
  keyProblem: (orgId: string) => Promise<string | null>;
  now: () => number;
  /** Resolves so many milliseconds later. */
  wait?: ((ms: number) => Promise<void>) | undefined;
}): PullRequestFollower {
  const { pool, access, keyProblem, now, wait } = deps;
  const log = (line: string) => console.log(line);
  const reader = new PullRequestReader({ apps: access.apps, tokens: new PullRequestTokens(access), now });
  const notices = new StuckNotices({ pool, reader, access, log });
  const watch = new PullRequestWatch({ pool, reader, notices, keyProblem, now });
  return new PullRequestFollower({ pool, watch, now, wait, log });
}
