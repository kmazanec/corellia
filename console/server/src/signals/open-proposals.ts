/** Assembles the proposal queue and the channels that fill it (ADR-055). */

import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import type { TriagePolicy } from '../factory.js';
import type { Identity } from '../identity/identity.js';
import { PgProposalQueue } from '../proposals/pg-proposal-queue.js';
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
}): Standing {
  const { pool, identity, policy, now = Date.now } = deps;
  const db = drizzle(pool);
  const proposals = new PgProposalQueue(pool, {
    now,
    ...(policy === undefined ? {} : { policy }),
    ...(identity === undefined ? {} : { keyProblem: (orgId: string) => identity.modelKeys.problem(orgId) }),
  });
  const findings = new FindingChannel({ db, proposals, now });
  if (identity === undefined) return { proposals, findings };
  const reader = new GitHubReader({ apps: identity.apps, ...identity.oauth });
  const issueLabel = deps.issueLabel?.trim() || DEFAULT_ISSUE_LABEL;
  return { proposals, findings, github: new GitHubSignals({ db, github: reader, proposals, issueLabel }) };
}
