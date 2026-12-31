/** Assembles the proposal queue, the channels that fill it (ADR-055), and the watch over the factory's pull requests (ADR-066). */

import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import type { TriagePolicy } from '../factory.js';
import type { Identity } from '../identity/identity.js';
import { RateLimits } from '../identity/rate-limits.js';
import { PgProposalQueue } from '../proposals/pg-proposal-queue.js';
import { followPullRequests } from '../pull-requests/follow-pull-requests.js';
import { FindingChannel } from './finding-channel.js';
import { GitHubReader } from './github-reader.js';
import { DEFAULT_ISSUE_LABEL, GitHubSignals } from './github-signals.js';
import type { Standing } from './schedule.js';

export function openProposals(deps: {
  pool: pg.Pool;
  /** Holds the GitHub App the signals are read as. */
  identity: Identity | undefined;
  policy?: TriagePolicy;
  issueLabel?: string | undefined;
  now?: () => number;
  /** Resolves so many milliseconds later. */
  wait?: (ms: number) => Promise<void>;
}): Standing {
  const { pool, identity, policy, now = Date.now, wait } = deps;
  const db = drizzle(pool);
  const proposals = new PgProposalQueue(pool, {
    now,
    ...(policy === undefined ? {} : { policy }),
    ...(identity === undefined ? {} : { keyProblem: (orgId: string) => identity.modelKeys.problem(orgId) }),
  });
  const findings = new FindingChannel({ db, proposals, now });
  if (identity === undefined) return { proposals, findings };
  const access = { apps: identity.apps, ...identity.oauth, limits: new RateLimits(now) };
  const pullRequests = followPullRequests({ pool, access, keyProblem: (orgId) => identity.modelKeys.problem(orgId), now, wait });
  const issueLabel = deps.issueLabel?.trim() || DEFAULT_ISSUE_LABEL;
  const github = new GitHubSignals({ db, github: new GitHubReader(access), proposals, pullRequests, issueLabel });
  return { proposals, findings, github, pullRequests };
}
