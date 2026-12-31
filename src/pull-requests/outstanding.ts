/**
 * What on a pull request still needs dealing with (ADR-066): words nobody has
 * answered, checks it broke, and a conflict with its base.
 */

import { digestOf } from '../triage/candidate.js';
import { oneLine } from '../triage/quoted-evidence.js';
import type { CheckSnapshot, Feedback, PullRequestRecord, PullRequestSnapshot } from './types.js';

export type Outstanding = {
  id: string;
  /**
   * Whether a revision has been given this already, and so may not be given it
   * again on its own. Words are the same words on every commit; a check or a
   * conflict is a new one when the commit is.
   */
  tried: boolean;
} & (
  | { kind: 'words'; feedback: Feedback }
  | { kind: 'check'; name: string; output: string; /** When it first failed. */ failedAt: number }
  | { kind: 'conflict'; base: string }
);

export type Round = PullRequestRecord['revisions'][number];

const CONFLICT = 'conflict';
const MAX_NAME_CHARS = 80;
const MAX_NAMES = 3;

/** The item a check is, on every commit. */
export const checkItemId = (key: string): string => `check-${digestOf(key)}`;

/** Whether an item is something a person wrote. */
export const isWords = (itemId: string): boolean => itemId !== CONFLICT && !itemId.startsWith('check-');

/** Everything outstanding, words first and oldest first. `rounds` are the revisions that count as tries. */
export function outstanding(record: PullRequestRecord, snapshot: PullRequestSnapshot, rounds: readonly Round[]): Outstanding[] {
  const given = new Set(rounds.flatMap((r) => r.items));
  const givenHere = new Set(rounds.filter((r) => r.headSha === snapshot.headSha).flatMap((r) => r.items));
  return [
    ...snapshot.feedback
      .filter((f) => !record.answers.has(f.id))
      .map((feedback) => ({ id: feedback.id, tried: given.has(feedback.id), kind: 'words' as const, feedback })),
    ...brokenChecks(snapshot).map((check) => ({ ...check, tried: givenHere.has(check.id), kind: 'check' as const })),
    ...(snapshot.mergeable === false ? [{ id: CONFLICT, tried: givenHere.has(CONFLICT), kind: 'conflict' as const, base: snapshot.base }] : []),
  ];
}

/** The names of the failing checks that fail on the base branch too. */
export const brokenBefore = ({ checks }: PullRequestSnapshot): string[] => namesOf(checks.filter((c) => c.state === 'failed' && c.onBase === 'failed'));

/** The names of the checks that finished without an answer, by whether the base branch passes them. */
export function unansweredChecks({ checks }: PullRequestSnapshot): { here: string[]; onBaseToo: string[] } {
  const unanswered = checks.filter((c) => c.state === 'unanswered');
  return { here: namesOf(unanswered.filter((c) => c.onBase === null)), onBaseToo: namesOf(unanswered.filter((c) => c.onBase !== null)) };
}

/** The checks this pull request broke. Results that cannot be told apart are one check, and any that failed fails it. */
function brokenChecks({ checks }: PullRequestSnapshot): { id: string; name: string; output: string; failedAt: number }[] {
  const broken = checks.filter((c) => c.state === 'failed' && c.onBase !== 'failed');
  return [...new Set(broken.map((c) => c.key))].map((key) => {
    const same = broken.filter((c) => c.key === key);
    return {
      id: checkItemId(key),
      name: same[0]!.name,
      output: same.map((c) => c.output).join('\n'),
      // One that does not say when it failed is not waited for.
      failedAt: Math.min(...same.map((c) => c.finishedAt ?? 0)),
    };
  });
}

export const namesOf = (checks: readonly CheckSnapshot[]): string[] => [...new Set(checks.map((c) => c.name))];

/** The items as a person would say them: `2 comments, the failing check “test”, and a conflict with main`. */
export function inWords(items: readonly Outstanding[]): string {
  const words = items.filter((i) => i.kind === 'words').length;
  const checks = items.flatMap((i) => (i.kind === 'check' ? [i.name] : []));
  return listed([
    ...(words === 0 ? [] : [words === 1 ? 'a comment' : `${words} comments`]),
    ...(checks.length === 0 ? [] : [`the failing ${checks.length === 1 ? 'check' : 'checks'} ${named(checks)}`]),
    ...items.flatMap((i) => (i.kind === 'conflict' ? [`a conflict with ${oneLine(i.base, MAX_NAME_CHARS)}`] : [])),
  ]);
}

/** Check names, which outsiders choose, made fit for a sentence. */
export function named(checks: readonly string[]): string {
  const shown = checks.slice(0, MAX_NAMES).map((name) => `“${oneLine(name, MAX_NAME_CHARS)}”`);
  return listed(checks.length > MAX_NAMES ? [...shown, `${checks.length - MAX_NAMES} more`] : shown);
}

const listed = (parts: readonly string[]): string => new Intl.ListFormat('en', { type: 'conjunction' }).format(parts);
