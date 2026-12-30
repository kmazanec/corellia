/**
 * A job's spend ceiling over all of its runs (ADR-063). A job runs again each
 * time a question it parked on is answered, its worker is lost, or an outage puts
 * it off, and the engine counts each run from nothing. So a run is given what the
 * ones before it left. Pure; the queues keep what each job has spent.
 */

import type { JobRecord } from '../contract/jobs.js';
import { DEFAULT_SPEND_CEILING_USD } from '../engine/tree-spend.js';
import { toMicros, toUsd } from './micro-dollars.js';

type CeiledJob = Pick<JobRecord, 'kind' | 'input'>;

/** A run is not started on less: a cent buys no step worth taking. */
const LEAST_RUN_MICROS = 10_000;

/** `job` asking for no more than its earlier runs, which spent `spentMicros`, left of its ceiling. */
export function onWhatIsLeft<J extends CeiledJob>(job: J, spentMicros: number): J {
  const ceiling = ceilingMicros(job);
  if (ceiling === null || spentMicros <= 0) return job;
  return { ...job, input: { ...job.input, spendCeilingUsd: toUsd(Math.max(0, ceiling - spentMicros)) } };
}

/** Why `job` cannot run again, or null when its earlier runs left it enough. */
export function ceilingSpent(job: CeiledJob, spentMicros: number): string | null {
  const ceiling = ceilingMicros(job);
  if (ceiling === null || spentMicros <= 0 || ceiling - spentMicros >= LEAST_RUN_MICROS) return null;
  return (
    `This job has spent ${dollars(spentMicros)} of its ${dollars(ceiling)} ceiling, which leaves too little to go on with. ` +
    'To finish the work, commission what remains as a new job with a ceiling that covers it.'
  );
}

/** Null for an improvement job that names no ceiling: its repo's envelope is charged for every run, and bounds them all. */
function ceilingMicros({ kind, input }: CeiledJob): number | null {
  if (input.spendCeilingUsd !== undefined) return toMicros(input.spendCeilingUsd);
  return kind === 'improvement' ? null : toMicros(DEFAULT_SPEND_CEILING_USD);
}

const dollars = (micros: number): string => `$${toUsd(micros).toFixed(2)}`;
