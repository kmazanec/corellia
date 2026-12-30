/** Assembles the control plane's part in seeing pull requests through (ADR-066). */

import type pg from 'pg';

import { PullRequestFollower } from './pull-request-follower.js';
import { PullRequestReader } from './pull-request-reader.js';
import { PullRequestWatch } from './pull-request-watch.js';
import type { GitHubAccess } from './repo-reads.js';
import { StuckNotices } from './stuck-notice.js';

export function followPullRequests(deps: { pool: pg.Pool; access: GitHubAccess; keyProblem: (orgId: string) => Promise<string | null>; now: () => number }): PullRequestFollower {
  const { pool, access, keyProblem, now } = deps;
  const watch = new PullRequestWatch({ pool, reader: new PullRequestReader(access), notices: new StuckNotices(access), keyProblem, now });
  return new PullRequestFollower({ pool, watch, now });
}
