/**
 * What the console says of a pull request the factory opened. Merging one is always
 * a person's decision, and nothing here may read as if the factory would.
 */

import type { PullRequest, ReviewItem } from '../api/pull-requests';
import type { Tone } from '../components/Mark';
import { dollars } from './money';

/** Whose turn it is: a person's, the factory's, nobody's, or that it is over. */
export type Turn = 'person' | 'factory' | 'nobody' | 'over';

export interface Said {
  turn: Turn;
  tone: Tone;
  label: string;
  /** Where it stands, as one sentence. */
  sentence: string;
}

type StandingName = NonNullable<PullRequest['standing']>['is'];

const STANDINGS: Record<StandingName, Omit<Said, 'sentence'>> = {
  ready: { turn: 'person', tone: 'good', label: 'Ready to merge' },
  stuck: { turn: 'person', tone: 'bad', label: 'Stuck' },
  revising: { turn: 'factory', tone: 'waiting', label: 'Being revised' },
  settling: { turn: 'factory', tone: 'waiting', label: 'Waiting' },
  stopped: { turn: 'nobody', tone: 'off', label: 'Left alone' },
};

const ENDINGS: Record<NonNullable<PullRequest['ended']>['as'], Pick<Said, 'tone' | 'label'>> = {
  merged: { tone: 'good', label: 'Merged' },
  closed: { tone: 'off', label: 'Closed' },
  reverted: { tone: 'bad', label: 'Reverted' },
};

const UNWATCHED: Record<NonNullable<PullRequest['unwatched']>, (repo: string) => string> = {
  'repo-not-enabled': (repo) => `${repo} is not enabled, so the factory does nothing about its pull requests.`,
  'not-followed': (repo) => `The factory is set to leave pull requests on ${repo} alone.`,
};

export function saidOf({ repo, standing, ended, directed, unwatched, beingWritten }: PullRequest): Said {
  if (ended !== null) return { turn: 'over', ...ENDINGS[ended.as], sentence: howItEnded(ended) };
  if (unwatched !== null) return { ...STANDINGS.stopped, sentence: UNWATCHED[unwatched](repo) };
  // A direction is on record a moment before the look that acts on it.
  const told = directed !== null && directed.at >= (standing?.since ?? 0) ? directed : null;
  if (told?.action === 'stop') return { ...STANDINGS.stopped, sentence: `${told.by} told the factory to leave this pull request alone.` };
  if (standing === null) {
    const sentence = beingWritten ? 'The job that opened it is still at work. The factory looks at it once that job has ended.' : 'The factory has not looked at it yet.';
    return { ...STANDINGS.settling, sentence };
  }
  if (told !== null && standing.is === 'stopped') return { ...STANDINGS.settling, sentence: `${told.by} told the factory to go on, and it is about to look again.` };
  return { ...STANDINGS[standing.is], sentence: standing.reason };
}

function howItEnded({ as, by, reason }: NonNullable<PullRequest['ended']>): string {
  const who = by === null ? '' : ` by ${by}`;
  if (as === 'merged') return `It was merged${who}.`;
  if (as === 'reverted') return `It was merged, and then taken back out${who}.`;
  return `It was closed${who} without being merged${reason === null ? '.' : `. The last thing a reviewer wrote: “${reason}”`}`;
}

/** What may still be spent on one. Improvement work can have no sum of its own, and then its repo's envelope bounds it. */
export function whatIsLeft({ allowedUsd, leftUsd }: PullRequest['money']): string {
  if (allowedUsd === null || leftUsd === null) return "What may be spent on it is what the repo's standing envelope has left.";
  return `${dollars(leftUsd)} is left of the ${dollars(allowedUsd)} that may be spent on it.`;
}

const OUTCOMES: Record<NonNullable<ReviewItem['outcome']>, { tone: Tone; label: string }> = {
  done: { tone: 'good', label: 'Done' },
  answered: { tone: 'good', label: 'Answered' },
  declined: { tone: 'off', label: 'Not done' },
  'out-of-scope': { tone: 'off', label: 'Outside this work' },
};

/** What became of one thing a revision was given. `over` says that the revision has ended, and will answer no more. */
export function outcomeOf({ outcome }: Pick<ReviewItem, 'outcome'>, over: boolean): { tone: Tone; label: string } {
  if (outcome !== null) return OUTCOMES[outcome];
  return over ? { tone: 'bad', label: 'No answer' } : { tone: 'waiting', label: 'No answer yet' };
}

/** What a revision was given, in a line, such as "2 comments by ada and a failed check (test)". */
export function givenInShort(items: readonly Pick<ReviewItem, 'kind' | 'by' | 'check'>[]): string {
  const comments = items.filter((i) => i.kind === 'comment');
  const checks = items.filter((i) => i.kind === 'check');
  const authors = [...new Set(comments.flatMap((i) => i.by ?? []))];
  const names = checks.flatMap((i) => i.check ?? []);
  return list([
    ...(comments.length === 0 ? [] : [`${comments.length === 1 ? 'a comment' : `${comments.length} comments`}${authors.length === 0 ? '' : ` by ${list(authors)}`}`]),
    ...(checks.length === 0 ? [] : [`${checks.length === 1 ? 'a failed check' : `${checks.length} failed checks`}${names.length === 0 ? '' : ` (${names.join(', ')})`}`]),
    ...(items.some((i) => i.kind === 'conflict') ? ['a merge conflict'] : []),
  ]);
}

/** What one of them is, before what it says. */
export function headingOf({ kind, by, check, path, line }: ReviewItem): string {
  if (kind === 'conflict') return 'It does not merge cleanly';
  if (kind === 'check') return check === null ? 'A check failed' : `The check “${check}” failed`;
  const where = path === null ? '' : ` on ${path}${line === null ? '' : `, line ${line}`}`;
  return `${by ?? 'Somebody'} commented${where}`;
}

function list(parts: readonly string[]): string {
  return parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}
