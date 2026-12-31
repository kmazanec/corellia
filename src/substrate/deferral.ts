/**
 * How a job waits out an outage: a GitHub, network, or database fault met while
 * making a claimed job ready to run (ADR-064). One set of rules for every job
 * queue, so each spaces and bounds the tries alike.
 */

const MINUTE_MS = 60_000;

/** The pause before each new try. A job that fails the try after the last one is blocked for its operator. */
export const DEFERRAL_DELAYS_MS: readonly number[] = [0.5, 2, 5, 15, 30, 60].map((minutes) => minutes * MINUTE_MS);

/** When a job already put off `deferrals` times in a row may be tried again, or null when it has had its last try. */
export function nextTryAt(deferrals: number, now: number): number | null {
  const delay = DEFERRAL_DELAYS_MS[deferrals];
  return delay === undefined ? null : now + delay;
}

/** What to tell the operator of a job that has had its last try. */
export function outOfTries(reason: string): string {
  return `${reason} (still failing after ${DEFERRAL_DELAYS_MS.length + 1} tries; commission the job again once it is fixed)`;
}
