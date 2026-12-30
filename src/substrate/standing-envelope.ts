/**
 * The arithmetic of a repo's standing envelope (ADR-027, ADR-056): a dollar
 * limit per window, what the open window has spent, and what one improvement
 * job may spend now. Pure; the queues store the rows and call these.
 *
 * Windows are laid end to end from `periodStart`. A window that has passed
 * resets to nothing spent: neither unused dollars nor an overrun carry over.
 * With no period there is one window, and only an operator raising the limit
 * makes room in it.
 */

import type { EnvelopeTerms, JobRecord } from '../contract/jobs.js';

export interface Envelope extends EnvelopeTerms {
  spentUsd: number;
  /** Wall-clock ms at which the window `spentUsd` belongs to opened. */
  periodStart: number;
}

/** An envelope opened at `now` with nothing spent. */
export function newEnvelope(terms: EnvelopeTerms, now: number): Envelope {
  return { limitUsd: terms.limitUsd, periodMs: terms.periodMs, spentUsd: 0, periodStart: now };
}

/** The envelope under new terms. Dollars spent in the open window stay spent; a new period length starts counting now. */
export function withTerms(envelope: Envelope, terms: EnvelopeTerms, now: number): Envelope {
  const open = openWindow(envelope, now);
  return {
    limitUsd: terms.limitUsd,
    periodMs: terms.periodMs,
    spentUsd: open.spentUsd,
    periodStart: terms.periodMs === open.periodMs ? open.periodStart : now,
  };
}

/** The envelope as it stands at `now`, moved on to the current window if its own has passed. */
export function openWindow(envelope: Envelope, now: number): Envelope {
  const { periodMs, periodStart } = envelope;
  if (periodMs === null || periodMs <= 0 || now < periodStart + periodMs) return envelope;
  const passed = Math.floor((now - periodStart) / periodMs);
  return { ...envelope, spentUsd: 0, periodStart: periodStart + passed * periodMs };
}

/** The envelope after spending `usd` at `now`. Dollars count in the window open when they are charged. */
export function charge(envelope: Envelope, usd: number, now: number): Envelope {
  const open = openWindow(envelope, now);
  return { ...open, spentUsd: open.spentUsd + usd };
}

/**
 * The dollars `job` may spend if it is claimed now, given an envelope in its
 * open window and the improvement jobs running on the same repo. Zero or less
 * means it may not be claimed.
 *
 * A running job's ceiling is committed to it until it stops and is charged for
 * what it really spent; one with no ceiling was granted everything there was.
 * A job that has never run needs its whole ceiling available, so a tree is not
 * started on dollars that cannot finish it. One that has run before (parked and
 * answered, or its worker lost) resumes on whatever is left.
 */
export function allowanceUsd(job: JobRecord, envelope: Envelope, running: readonly JobRecord[]): number {
  const committed = running.reduce((usd, j) => usd + (j.input.spendCeilingUsd ?? Infinity), 0);
  const available = envelope.limitUsd - envelope.spentUsd - committed;
  const ceiling = job.input.spendCeilingUsd ?? available;
  if (job.attempts === 0 && available < ceiling) return 0;
  return Math.min(ceiling, available);
}
