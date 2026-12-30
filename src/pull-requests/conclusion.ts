/**
 * How a pull request ended, recorded as ground truth (ADR-066, ADR-024). The
 * outcome labels the root of the job that opened it and of every revision that
 * pushed to it. A label covers its whole tree and the last one counts, so a revert
 * outranks the merge before it.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { PrConclusion } from '../contract/pull-request.js';
import { maskSecretValues } from '../library/secret-values.js';
import { oneLine } from '../triage/quoted-evidence.js';
import type { PullRequestRecord, PullRequestSnapshot } from './types.js';

/** Where these labels say they came from. */
export const PULL_REQUEST_SOURCE = 'github:pull-request';
const MAX_REASON_CHARS = 500;

/** A commit on the base branch that takes a merged pull request back out. */
export interface Revert {
  sha: string;
  by: string | null;
  /** What was said of it. Outside text. */
  reason: string | null;
}

interface Ending {
  is: PrConclusion;
  at: number;
  by: string | null;
  sha: string | null;
  reason: string | null;
}

/** The events that record how `record` ended. Empty when it has not, or when the log already says so. */
export function conclude(record: PullRequestRecord, seen: Pick<PullRequestSnapshot, 'state' | 'ending'> | Revert, now: number): FactoryEvent[] {
  const ending = 'state' in seen ? endingOf(seen, now) : { ...seen, is: 'reverted' as const, at: now };
  if (ending === null || !isNews(ending.is, record.conclusion?.is)) return [];
  const { url, openedBy } = record.pullRequest;
  const reason = ending.reason === null ? '' : oneLine(maskSecretValues(ending.reason), MAX_REASON_CHARS);
  return [
    {
      type: 'pr-concluded',
      at: ending.at,
      goalId: openedBy,
      url,
      conclusion: ending.is,
      ...(ending.by === null ? {} : { by: ending.by }),
      ...(ending.sha === null ? {} : { sha: ending.sha }),
      ...(reason === '' ? {} : { reason }),
    },
    ...[openedBy, ...record.revisions.filter((r) => r.pushed).map((r) => r.jobId)].map((goalId): FactoryEvent => ({
      type: 'golden-label',
      at: now,
      goalId,
      outcome: ending.is === 'merged' ? 'merged' : 'rejected',
      source: PULL_REQUEST_SOURCE,
      ...(reason === '' ? {} : { note: reason }),
    })),
  ];
}

function endingOf({ state, ending }: Pick<PullRequestSnapshot, 'state' | 'ending'>, now: number): Ending | null {
  if (state === 'open') return null;
  return {
    is: state,
    // When it ended, not when that was noticed: the time a revert has is counted from here.
    at: Math.min(ending?.at ?? now, now),
    by: ending?.by ?? null,
    sha: state === 'merged' ? (ending?.mergeSha ?? null) : null,
    reason: ending?.lastWord ?? null,
  };
}

/** GitHub calls a reverted pull request merged for ever, and only a merged one can be reverted. */
function isNews(is: PrConclusion, known: PrConclusion | undefined): boolean {
  if (is === 'reverted') return known === 'merged';
  return is !== known && known !== 'merged' && known !== 'reverted';
}
