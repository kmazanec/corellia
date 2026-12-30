/**
 * What a pull request's commission still admits (ADR-066): when the factory stops
 * revising it and leaves it to a person, and what sets it going again.
 */

import type { JobState } from '../contract/jobs.js';
import { remark } from './outside-text.js';
import { inWords, isWords, type Outstanding, type Round } from './outstanding.js';
import { wasOvertaken } from './overtaken.js';
import type { Direction, PrDecision, PullRequestRecord, PullRequestSnapshot, RevisionTerms } from './types.js';
import { wasWithdrawn } from './withdrawn.js';

/** The most revisions of one pull request, until a person says to go on. */
export const MAX_REVISIONS = 10;
/** The most of them in a row with nothing new from a person. */
export const MAX_UNPROMPTED_REVISIONS = 3;
/** Less than this buys no revision worth starting. */
export const MIN_REVISION_USD = 0.5;

const MAX_DETAIL_CHARS = 300;
/** How a sentence for GitHub ends when it leaves something out. */
export const MORE_IN_CONSOLE = 'The console has the details.';

/** The last thing a person told the factory, whether on the pull request or in the console. */
export function lastDirection(record: PullRequestRecord, snapshot: PullRequestSnapshot): Pick<Direction, 'action' | 'by' | 'at'> | null {
  return directions(record, snapshot).reduce<Pick<Direction, 'action' | 'by' | 'at'> | null>(
    // Of two at one moment, stopping is the safer to obey.
    (last, d) => (last === null || d.at > last.at || (d.at === last.at && d.action === 'stop') ? d : last),
    null,
  );
}

/**
 * The revisions that count, against the limits and as tries: those queued since a
 * person last said to go on, less any that had no chance to deal with what it was
 * given, because it was withdrawn or somebody pushed ahead of it.
 */
export function countedRounds(record: PullRequestRecord, snapshot: PullRequestSnapshot, { jobs }: RevisionTerms): Round[] {
  const resumedAt = Math.max(-Infinity, ...directions(record, snapshot).filter((d) => d.action === 'resume').map((d) => d.at));
  return record.revisions.filter((r) => {
    const job = jobs.get(r.jobId);
    return r.at > resumedAt && !(job !== undefined && (wasWithdrawn(job) || wasOvertaken(job)));
  });
}

/** What keeps the factory from going on, for the console and, where that says too much, for GitHub. */
export type Obstacle = Pick<PrDecision, 'reason' | 'forGitHub'>;

/** Why `open`, which is not empty, may not be given to another revision, or null when it may. */
export function whyNotRevise(open: readonly Outstanding[], rounds: readonly Round[], snapshot: PullRequestSnapshot, { leftUsd, jobs }: RevisionTerms): Obstacle | null {
  if (rounds.length >= MAX_REVISIONS) {
    return { reason: `The factory has made ${rounds.length} revisions here without being told to go on, which is as many as it may.` };
  }
  const isNew = (i: Outstanding) => !i.tried;
  if (rounds.length > 0 && !open.some((i) => i.kind === 'words' && isNew(i))) {
    if (!open.some(isNew) && !hasMovedOn(snapshot, rounds)) {
      return whatWentWrong(rounds, jobs, open) ?? { reason: `A revision has already worked on ${inWords(open)} at this commit, and the same again would change nothing.` };
    }
    if (unpromptedInARow(rounds) >= MAX_UNPROMPTED_REVISIONS) {
      return { reason: `The last ${MAX_UNPROMPTED_REVISIONS} revisions still left ${inWords(open)}, and no reviewer has said anything new since.` };
    }
  }
  if (leftUsd !== null && leftUsd < MIN_REVISION_USD) {
    return {
      reason: `Only $${Math.max(0, leftUsd).toFixed(2)} is left of what may be spent on this pull request, too little to deal with ${inWords(open)}.`,
      forGitHub: `What is left to spend on this pull request is too little to deal with ${inWords(open)}. ${MORE_IN_CONSOLE}`,
    };
  }
  return null;
}

/** How the last revision fell short, when nobody has done anything about it since and nothing it was given is open. */
export function whyNotFinished(rounds: readonly Round[], snapshot: PullRequestSnapshot, { jobs }: RevisionTerms): Obstacle | null {
  return hasMovedOn(snapshot, rounds) ? null : whatWentWrong(rounds, jobs, []);
}

/** Whether somebody else has put a commit on the branch since the last revision was queued. A push that the log does not name may be the one at the head. */
function hasMovedOn({ headSha }: PullRequestSnapshot, rounds: readonly Round[]): boolean {
  const last = rounds.at(-1);
  return last !== undefined && ![last.headSha, ...last.pushes].some((sha) => sha === headSha || sha === null);
}

/** How the last revision fell short, or null when it finished and answered every comment it was given. */
function whatWentWrong(rounds: readonly Round[], jobs: RevisionTerms['jobs'], open: readonly Outstanding[]): Obstacle | null {
  const last = rounds.at(-1);
  const job = jobs.get(last?.jobId ?? '');
  if (job !== undefined && job.state !== 'done') {
    const shortfall = SHORTFALL[job.state] ?? 'The last revision did not finish';
    const detail = remark(job.detail ?? '', MAX_DETAIL_CHARS);
    return detail === '' ? { reason: `${shortfall}.` } : { reason: `${shortfall}: ${detail}`, forGitHub: `${shortfall}. ${MORE_IN_CONSOLE}` };
  }
  const unanswered = open.filter((i) => i.kind === 'words' && last?.items.includes(i.id));
  return unanswered.length === 0 ? null : { reason: `The last revision ended without an answer to ${inWords(unanswered)}.` };
}

const SHORTFALL: Partial<Record<JobState, string>> = {
  cancelled: 'The last revision was cancelled before it began',
  interrupted: 'The last revision was cut short',
};

/** How many of the latest revisions, in a row, were given no words that the ones before them had not. */
function unpromptedInARow(rounds: readonly Round[]): number {
  const heard = new Set<string>();
  let inARow = 0;
  for (const { items } of rounds) {
    const words = items.filter(isWords);
    inARow = words.some((id) => !heard.has(id)) ? 0 : inARow + 1;
    for (const id of words) heard.add(id);
  }
  return inARow;
}

function directions({ directed }: PullRequestRecord, snapshot: PullRequestSnapshot): Pick<Direction, 'action' | 'by' | 'at'>[] {
  return directed === null ? snapshot.directions : [...snapshot.directions, directed];
}
