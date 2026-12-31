/**
 * Where an open pull request stands, and the revision to queue when it needs one
 * (ADR-066). Pure: the caller asks GitHub and the log, and acts on the answer.
 */

import type { PrStanding } from '../contract/pull-request.js';
import type { JobState } from '../contract/jobs.js';
import { oneLine } from '../triage/quoted-evidence.js';
import { whatHangs, whatIsPending, whatMayFollow } from './awaited.js';
import { brokenBefore, inWords, named, outstanding, unansweredChecks, type Outstanding, type Round } from './outstanding.js';
import { itemsForRevision } from './review-items.js';
import { countedRounds, lastDirection, whyNotFinished, whyNotRevise, type Obstacle } from './revision-limits.js';
import type { PrDecision, PullRequestRecord, PullRequestSnapshot, RevisionTerms } from './types.js';

const MINUTE_MS = 60_000;
/** How long a reviewer has said nothing before what they wrote is taken up. */
export const QUIET_MS = 2 * MINUTE_MS;
/** How long after the first failure to wait for the checks still running. */
export const OTHER_CHECKS_MS = 15 * MINUTE_MS;

export function decide(record: PullRequestRecord, snapshot: PullRequestSnapshot, terms: RevisionTerms): PrDecision {
  const stopped = whyStopped(record, snapshot, terms);
  if (stopped !== null) return stands('stopped', stopped);

  const underWay = UNDER_WAY[terms.jobs.get(record.revisions.at(-1)?.jobId ?? '')?.state ?? 'done'];
  if (underWay !== undefined) return stands('revising', underWay);

  const rounds = countedRounds(record, snapshot, terms);
  const open = outstanding(record, snapshot, rounds);
  if (open.length === 0) return whenNothingIsOpen(record, snapshot, rounds, terms);

  const early = whyTooEarly(open, snapshot, terms.now);
  if (early !== null) return stands('settling', early.reason, early.until);

  const obstacle = whyNotRevise(open, rounds, snapshot, terms);
  if (obstacle !== null) return stuckOn(obstacle);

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

/** Where it stands once nothing is left to come; until then it settles. */
function whenNothingIsOpen(record: PullRequestRecord, snapshot: PullRequestSnapshot, rounds: readonly Round[], terms: RevisionTerms): PrDecision {
  const hanging = whatHangs(record, snapshot, terms.now);
  const pending = hanging === null ? whatIsPending(record, snapshot, terms.now) : null;
  if (pending !== null) return stands('settling', pending.reason, pending.until);

  const end = whereItEnds(snapshot, whyNotFinished(rounds, snapshot, terms), hanging ?? whatNeedsAnswering(snapshot));
  const more = whatMayFollow(record, snapshot, terms.now);
  // Where it already stands on this commit, that was waited for.
  const isKnown = record.standing?.headSha === snapshot.headSha && record.standing.is === end.standing;
  return more === null || isKnown ? end : stands('settling', more.reason, more.until);
}

function whereItEnds(snapshot: PullRequestSnapshot, shortfall: Obstacle | null, needsAPerson: string | null): PrDecision {
  if (shortfall !== null) return stuckOn(shortfall);
  if (needsAPerson !== null) return stands('stuck', needsAPerson);
  return snapshot.draft ? stands('settling', `It is a draft. ${inShort(snapshot)}`) : stands('ready', inShort(snapshot));
}

/** What to say of the checks that finished without an answer here only, or null when there are none. */
function whatNeedsAnswering(snapshot: PullRequestSnapshot): string | null {
  const { here } = unansweredChecks(snapshot);
  if (here.length === 0) return null;
  const them = here.length === 1 ? 'it' : 'them';
  return `${named(here)} finished without an answer. Somebody has to run ${them} again or let ${them} go on.`;
}

/** What is to be said of one that needs nothing more. */
function inShort(snapshot: PullRequestSnapshot): string {
  const base = oneLine(snapshot.base, 80);
  const broken = brokenBefore(snapshot);
  const unanswered = unansweredChecks(snapshot).onBaseToo;
  const before = [
    ...(broken.length === 0 ? [] : [`${named(broken)} ${broken.length === 1 ? 'fails' : 'fail'} both here and on ${base}`]),
    ...(unanswered.length === 0 ? [] : [`${named(unanswered)} ${unanswered.length === 1 ? 'has' : 'have'} passed neither here nor on ${base}`]),
  ];
  if (before.length > 0) return `Nothing is unanswered and it merges cleanly, but ${before.join(', and ')}.`;
  return `${snapshot.checks.length === 0 ? 'It has no checks' : 'Its checks pass'}, nothing is unanswered, and it merges cleanly.`;
}

function stands(standing: PrStanding, reason: string, lookAgainAt: number | null = null): PrDecision {
  return { standing, reason, revise: [], lookAgainAt };
}

const stuckOn = (obstacle: Obstacle): PrDecision => ({ ...stands('stuck', obstacle.reason), ...obstacle });
