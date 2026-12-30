/**
 * What a pull request's commission still admits (ADR-066): when the factory stops
 * revising it and leaves it to a person, and what sets it going again.
 */

import type { JobState } from '../contract/jobs.js';
import { remark } from './outside-text.js';
import { inWords, isWords, type Outstanding, type Round } from './outstanding.js';
import { wasOvertaken } from './overtaken.js';
import type { Direction, PullRequestRecord, PullRequestSnapshot, RevisionTerms } from './types.js';

/** The most revisions of one pull request, until a person says to go on. */
export const MAX_REVISIONS = 10;
/** The most of them in a row with nothing new from a person. */
export const MAX_UNPROMPTED_REVISIONS = 3;
/** Less than this buys no revision worth starting. */
export const MIN_REVISION_USD = 0.5;

const MAX_DETAIL_CHARS = 300;

/** The last thing a person told the factory, whether on the pull request or in the console. */
export function lastDirection(record: PullRequestRecord, snapshot: PullRequestSnapshot): Pick<Direction, 'action' | 'by' | 'at'> | null {
  return directions(record, snapshot).reduce<Pick<Direction, 'action' | 'by' | 'at'> | null>(
    // Of two at one moment, stopping is the safer to obey.
    (last, d) => (last === null || d.at > last.at || (d.at === last.at && d.action === 'stop') ? d : last),
    null,
  );
}

/** The revisions that count against the limits: those queued since a person last said to go on. */
export function countedRounds(record: PullRequestRecord, snapshot: PullRequestSnapshot): Round[] {
  const resumedAt = Math.max(-Infinity, ...directions(record, snapshot).filter((d) => d.action === 'resume').map((d) => d.at));
  return record.revisions.filter((r) => r.at > resumedAt);
}

/** Why `open` may not be given to another revision, or null when it may. */
export function whyNotRevise(open: readonly Outstanding[], rounds: readonly Round[], { leftUsd, lastRevision }: RevisionTerms): string | null {
  if (rounds.length >= MAX_REVISIONS) {
    return `The factory has made ${rounds.length} revisions here without being told to go on, which is as many as it may.`;
  }
  const last = rounds.at(-1);
  if (last !== undefined && !open.some((i) => i.kind === 'words' && !i.tried)) {
    const unfinished = whatWentWrong(last, open, lastRevision);
    if (unfinished !== null) return unfinished;
    if (open.every((i) => i.tried)) {
      return `A revision has already worked on ${inWords(open)} at this commit, and the same again would change nothing.`;
    }
    if (unpromptedInARow(rounds) >= MAX_UNPROMPTED_REVISIONS) {
      return `The last ${MAX_UNPROMPTED_REVISIONS} revisions still left ${inWords(open)}, and no reviewer has said anything new since.`;
    }
  }
  if (leftUsd < MIN_REVISION_USD) {
    return `Only $${Math.max(0, leftUsd).toFixed(2)} is left of what may be spent on this pull request, too little to deal with ${inWords(open)}.`;
  }
  return null;
}

/** How the last revision fell short, or null when it finished and answered every comment it was given, or somebody pushed ahead of it. */
function whatWentWrong(last: Round, open: readonly Outstanding[], job: RevisionTerms['lastRevision']): string | null {
  if (wasOvertaken(job)) return null;
  if (job !== null && job.state !== 'done') {
    const detail = remark(job.detail ?? '', MAX_DETAIL_CHARS);
    return `${SHORTFALL[job.state] ?? 'The last revision did not finish'}${detail === '' ? '.' : `: ${detail}`}`;
  }
  const unanswered = open.filter((i) => i.kind === 'words' && last.items.includes(i.id));
  return unanswered.length === 0 ? null : `The last revision ended without an answer to ${inWords(unanswered)}.`;
}

const SHORTFALL: Partial<Record<JobState, string>> = {
  cancelled: 'The last revision was withdrawn before it began',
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
