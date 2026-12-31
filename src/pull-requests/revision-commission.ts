/**
 * The job that revises a pull request (ADR-066). What it may touch, run, and
 * fetch is what the pull request was commissioned with, and what it may spend is
 * what that commission has left. Nothing on the pull request sets any of it.
 */

import type { CommissionInput } from '../contract/brief.js';
import type { ReviewItem, RevisePrSpec } from '../contract/pull-request.js';
import type { GoverningCriteria } from './governing-criteria.js';
import type { PullRequestRecord, PullRequestSnapshot } from './types.js';

const REVISION_BUDGET = { attempts: 3, tokens: 200_000, toolCalls: 200, wallClockMs: 1_800_000 };

/** The round after the last one there was. */
export const nextRound = ({ revisions }: PullRequestRecord): number => Math.max(0, ...revisions.map((r) => r.round)) + 1;

/**
 * The commission of the next revision. Its id is built from the round, so that
 * queueing the same one twice is refused. `items` are what the decision named,
 * and the ids to record as given to it.
 */
export function revisionCommission(revision: {
  record: PullRequestRecord;
  snapshot: Pick<PullRequestSnapshot, 'base' | 'headSha'>;
  items: ReviewItem[];
  /** What the job that opened the pull request was commissioned with. */
  origin: CommissionInput;
  /** What the last job to change the pull request was held to. */
  held: GoverningCriteria;
  /** Null where the job that opened it had no ceiling: then neither has this, and the queue bounds it as it bounded that. */
  leftUsd: number | null;
}): CommissionInput {
  const { record, snapshot, items, origin, held, leftUsd } = revision;
  const { pullRequest } = record;
  const { intent, declaredScripts, declaredCaptures, optionalChecks, external } = origin;
  const spec: RevisePrSpec = {
    pullRequest: { ...pullRequest, base: snapshot.base },
    headSha: snapshot.headSha,
    commissioned: { title: origin.title, spec: origin.spec },
    items,
    ...held,
  };
  return {
    id: `${pullRequest.openedBy}-revision-${nextRound(record)}`,
    title: `Revise pull request #${pullRequest.number}`,
    rootType: 'revise-pr',
    spec,
    scope: origin.scope,
    budget: REVISION_BUDGET,
    ...(leftUsd === null ? {} : { spendCeilingUsd: Math.max(0, leftUsd) }),
    ...(intent === undefined ? {} : { intent }),
    ...(declaredScripts === undefined ? {} : { declaredScripts }),
    ...(declaredCaptures === undefined ? {} : { declaredCaptures }),
    ...(optionalChecks === undefined ? {} : { optionalChecks }),
    ...(external === undefined ? {} : { external }),
  };
}
