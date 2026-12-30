/**
 * What a pull request with nothing outstanding still waits for (ADR-066): checks
 * that run or have yet to appear, and GitHub's word on whether it merges.
 */

import { named, namesOf } from './outstanding.js';
import type { CheckSnapshot, PullRequestRecord, PullRequestSnapshot } from './types.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** How long a new commit may have no checks before it is taken to have none. */
export const CHECKS_APPEAR_MS = 5 * MINUTE_MS;
/** How long after a check finishes the ones that waited for it may take to appear. */
export const CHECKS_FOLLOW_MS = MINUTE_MS;
/** How long a check may run before somebody is told that it has not finished. */
export const CHECK_HANGS_MS = 6 * HOUR_MS;
/** How long GitHub is given to work out whether the branch merges. */
export const MERGEABLE_MS = MINUTE_MS / 2;

export interface Awaited {
  reason: string;
  /** When the wait is over, whatever comes. */
  until: number;
}

/** What is known not to be over, or null. */
export function whatIsPending(record: PullRequestRecord, snapshot: PullRequestSnapshot, now: number): Awaited | null {
  const running = snapshot.checks.filter((c) => c.state === 'running');
  if (running.length > 0) {
    return { reason: 'Not every check has finished.', until: Math.min(...running.map(beganAt(record, snapshot, now))) + CHECK_HANGS_MS };
  }
  return snapshot.mergeable === null ? { reason: 'GitHub is working out whether it merges cleanly.', until: now + MERGEABLE_MS } : null;
}

/** What to say of the checks that have run for so long that nobody should wait for them, or null when there are none. */
export function whatHangs(record: PullRequestRecord, snapshot: PullRequestSnapshot, now: number): string | null {
  const { standing } = record;
  const running = snapshot.checks.filter((c) => c.state === 'running');
  const began = beganAt(record, snapshot, now);
  const hung = running.filter((c) => now - began(c) >= CHECK_HANGS_MS);
  // One that never says when it began hangs for as long as that is what the pull request stands stuck on.
  const orUnknown = inWords(running.filter((c) => c.startedAt === null || hung.includes(c)));
  if (standing?.headSha === snapshot.headSha && standing.reason === orUnknown) return orUnknown;
  return hung.length === 0 ? null : inWords(hung);
}

function inWords(hung: readonly CheckSnapshot[]): string {
  const names = namesOf(hung);
  return `${named(names)} ${names.length === 1 ? 'has' : 'have'} not finished in ${CHECK_HANGS_MS / HOUR_MS} hours. Somebody has to see why.`;
}

/** What may yet come although nothing runs, or null once it would have. */
export function whatMayFollow({ standing }: PullRequestRecord, { checks, headSha }: PullRequestSnapshot, now: number): Awaited | null {
  // A commit is as old as the first look that found it.
  const awaited =
    checks.length === 0
      ? { reason: 'No check has started on the latest commit yet.', until: (standing?.headSha === headSha ? standing.since : now) + CHECKS_APPEAR_MS }
      : { reason: 'The checks have only just finished, and more may follow.', until: Math.max(...checks.map((c) => c.finishedAt ?? 0)) + CHECKS_FOLLOW_MS };
  return now < awaited.until ? awaited : null;
}

/** When a check began. One that does not say so began when this commit was first waited on. */
function beganAt({ standing }: PullRequestRecord, { headSha }: PullRequestSnapshot, now: number): (check: CheckSnapshot) => number {
  const waitedSince = standing?.headSha === headSha && standing.is === 'settling' ? standing.since : now;
  return (check) => check.startedAt ?? waitedSince;
}
