/**
 * Where an open pull request stands, and the revision to queue when it needs one
 * (ADR-066). Pure: the caller asks GitHub and the log, and acts on the answer.
 */

import type { PrStanding } from '../contract/pull-request.js';
import type { JobState } from '../contract/jobs.js';
import { oneLine } from '../triage/quoted-evidence.js';
import { brokenBefore, inWords, named, outstanding, unansweredChecks, type Outstanding } from './outstanding.js';
import { wasOvertaken } from './overtaken.js';
import { itemsForRevision } from './review-items.js';
import { countedRounds, lastDirection, whyNotRevise } from './revision-limits.js';
import type { PrDecision, PullRequestRecord, PullRequestSnapshot, RevisionTerms } from './types.js';

const MINUTE_MS = 60_000;
/** How long a reviewer has said nothing before what they wrote is taken up. */
export const QUIET_MS = 2 * MINUTE_MS;
/** How long after the first failure to wait for the checks still running. */
export const OTHER_CHECKS_MS = 15 * MINUTE_MS;
/** How long a new commit may have no checks before it is taken to have none. */
export const CHECKS_APPEAR_MS = 5 * MINUTE_MS;
/** How long after a check finishes the ones that waited for it may take to appear. */
export const CHECKS_FOLLOW_MS = MINUTE_MS;
/** How long GitHub is given to work out whether the branch merges. */
export const MERGEABLE_MS = MINUTE_MS / 2;

export function decide(record: PullRequestRecord, snapshot: PullRequestSnapshot, terms: RevisionTerms): PrDecision {
  const stopped = whyStopped(record, snapshot, terms);
  if (stopped !== null) return stands('stopped', stopped);

  const underWay = UNDER_WAY[terms.lastRevision?.state ?? 'done'];
  if (underWay !== undefined) return stands('revising', underWay);

  const rounds = countedRounds(record, snapshot);
  // One that somebody pushed ahead of had no chance to deal with what it was given.
  const open = outstanding(record, snapshot, wasOvertaken(terms.lastRevision) ? rounds.slice(0, -1) : rounds);
  if (open.length === 0) return whenNothingIsOpen(record, snapshot, terms.now);

  const early = whyTooEarly(open, snapshot, terms.now);
  if (early !== null) return stands('settling', early.reason, early.until);

  const stuck = whyNotRevise(open, rounds, terms);
  if (stuck !== null) return stands('stuck', stuck);

  return { ...stands('revising', `A revision is to deal with ${inWords(open)}.`), revise: itemsForRevision(open) };
}

function whyStopped(record: PullRequestRecord, snapshot: PullRequestSnapshot, { followed }: RevisionTerms): string | null {
  if (snapshot.state !== 'open') return 'This pull request is no longer open.';
  if (!followed) return 'The factory is not set to follow pull requests on this repo.';
  const last = lastDirection(record, snapshot);
  return last?.action === 'stop' ? `${oneLine(last.by, 80)} told the factory to leave this pull request alone.` : null;
}

const UNDER_WAY: Partial<Record<JobState, string>> = {
  queued: 'A revision is waiting to start.',
  running: 'A revision is under way.',
  parked: 'A revision has asked a question and is waiting for the answer.',
};

/** Why to leave what is open for now, and until when, or null when it is time. */
function whyTooEarly(open: readonly Outstanding[], { checks }: PullRequestSnapshot, now: number): { reason: string; until: number } | null {
  const newWords = open.flatMap((i) => (i.kind === 'words' && !i.tried ? [i.feedback.at] : []));
  const quietAt = Math.max(...newWords) + QUIET_MS;
  if (now < quietAt) return { reason: 'A reviewer has only just written, and may not have finished.', until: quietAt };

  // Words and a conflict do not wait for checks, and take the failures there are with them.
  const failures = open.flatMap((i) => (i.kind === 'check' ? [i.failedAt] : []));
  if (failures.length < open.length || !checks.some((c) => c.state === 'running')) return null;
  const enoughAt = Math.min(...failures) + OTHER_CHECKS_MS;
  return now < enoughAt ? { reason: `Other checks have not finished yet, beside ${inWords(open)}.`, until: enoughAt } : null;
}

/** Ready, unless something is still unknown, or only a person can find it out. */
function whenNothingIsOpen(record: PullRequestRecord, snapshot: PullRequestSnapshot, now: number): PrDecision {
  const { checks, mergeable } = snapshot;
  if (checks.some((c) => c.state === 'running')) return stands('settling', 'Not every check has finished.');
  if (mergeable === null) return stands('settling', 'GitHub is working out whether it merges cleanly.', now + MERGEABLE_MS);

  const appearedBy = checks.length === 0 ? checksDueBy(record, snapshot, now) : Math.max(...checks.map((c) => c.finishedAt ?? 0)) + CHECKS_FOLLOW_MS;
  if (now < appearedBy) {
    return stands('settling', checks.length === 0 ? 'No check has started on the latest commit yet.' : 'The checks have only just finished, and more may follow.', appearedBy);
  }

  const unanswered = unansweredChecks(snapshot);
  if (unanswered.here.length > 0) {
    const them = unanswered.here.length === 1 ? 'it' : 'them';
    return stands('stuck', `${named(unanswered.here)} finished without an answer. Somebody has to run ${them} again or let ${them} go on.`);
  }

  const base = oneLine(snapshot.base, 80);
  const broken = brokenBefore(snapshot);
  const before = [
    ...(broken.length === 0 ? [] : [`${named(broken)} ${broken.length === 1 ? 'fails' : 'fail'} both here and on ${base}`]),
    ...(unanswered.onBaseToo.length === 0 ? [] : [`${named(unanswered.onBaseToo)} ${unanswered.onBaseToo.length === 1 ? 'has' : 'have'} passed neither here nor on ${base}`]),
  ];
  if (before.length > 0) return stands('ready', `Nothing is unanswered and it merges cleanly, but ${before.join(', and ')}.`);
  return stands('ready', `${checks.length === 0 ? 'It has no checks' : 'Its checks pass'}, nothing is unanswered, and it merges cleanly.`);
}

/** When a commit with no checks is taken to have none. A commit is as old as the first look that found it. */
function checksDueBy({ standing }: PullRequestRecord, { headSha }: PullRequestSnapshot, now: number): number {
  if (standing?.headSha !== headSha) return now + CHECKS_APPEAR_MS;
  // Its checks were waited for before it was called ready.
  return standing.is === 'ready' ? standing.since : standing.since + CHECKS_APPEAR_MS;
}

function stands(standing: PrStanding, reason: string, lookAgainAt: number | null = null): PrDecision {
  return { standing, reason, revise: [], lookAgainAt };
}
