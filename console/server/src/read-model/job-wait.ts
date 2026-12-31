/**
 * Why a queued job has not started, in words for whoever is looking at it.
 *
 * The claim rules name the reason (ADR-056); this says what it means and who can
 * do something about it. The queue's own sentence is left out on purpose: it can
 * name another job or an operator's budget, and the reader may be allowed to
 * know about neither.
 */

import type { JobHold, JobHoldReason, JobRecord } from '../factory.js';

export interface JobWait {
  /** `next-free-worker` when nothing holds the job: it is only waiting its turn. */
  reason: JobHoldReason | 'next-free-worker';
  explanation: string;
  /** Who can move it along, or that nobody needs to. */
  remedy: string;
}

/** What `job` is waiting for, or null when it is not in the queue. */
export function waitOf(job: JobRecord, hold: JobHold | undefined): JobWait | null {
  if (job.state !== 'queued') return null;
  const reason = hold?.reason ?? 'next-free-worker';
  return { reason, ...WORDS[reason](job) };
}

const WORDS: Record<JobWait['reason'], (job: JobRecord) => Omit<JobWait, 'reason'>> = {
  'next-free-worker': ({ repo, affinityWorkerId }) =>
    affinityWorkerId === null
      ? {
          explanation: `Waiting for a free worker that serves ${repo}.`,
          remedy: 'Nobody needs to act: the next free worker takes it.',
        }
      : {
          explanation: `Waiting for ${affinityWorkerId}, the worker that holds its files, to be free.`,
          remedy: `Nobody needs to act. If that worker is gone, any other that serves ${repo} takes it.`,
        },
  'no-worker': ({ repo }) => ({
    explanation: `No running worker serves ${repo}.`,
    remedy: "The factory's operator can start one. The job is taken as soon as a worker is up.",
  }),
  'repo-not-ready': ({ repo }) => ({
    explanation: `${repo} is not ready to take jobs.`,
    remedy: 'An admin of the repo and its org can enable it.',
  }),
  'waiting-on-product': ({ repo }) => ({
    explanation: `Product work on ${repo} goes first, and some is still queued or running.`,
    remedy: 'Nobody needs to act: it starts when that work is done or parked.',
  }),
  'envelope-empty': ({ repo }) => ({
    explanation: `The standing budget for improvement work on ${repo} is spent, or was never set.`,
    remedy: "The factory's operator sets that budget.",
  }),
  'spend-cap': () => ({
    explanation: 'A monthly spend cap leaves too little for it, counting what running jobs may still spend.',
    remedy: 'It starts when running jobs give back enough, when the month turns, or when whoever set the cap raises it.',
  }),
  'scope-busy': ({ repo }) => ({
    explanation: `A running job on ${repo} may be changing the same files.`,
    remedy: 'Nobody needs to act: it starts when that job stops.',
  }),
  deferred: () => ({
    explanation: 'A service it needs was down when a worker last took it.',
    remedy: 'Nobody needs to act: it is tried again after a pause.',
  }),
};
