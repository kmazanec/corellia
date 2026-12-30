/**
 * How each entrypoint takes part in the improvement loop (ADR-027, ADR-056).
 *
 * Improvement work changes the factory's own repo and no other, so both need
 * `FACTORY_REPO_SLUG` to say which repo that is. A queue worker hands blockers
 * to the queue; the single daemon runs the work itself.
 */

import type { StandingEnvelope } from '../contract/brief.js';
import type { EventStore } from '../contract/events.js';
import type { ImprovementQueue, JobRecord } from '../contract/jobs.js';
import { improvementCommission, recordRoutedBlockers } from '../listener/improvement-commission.js';
import type { ImprovementMinter } from '../listener/listener.js';

export interface ImprovementLoopOptions {
  queue: ImprovementQueue;
  store: EventStore;
  /** The factory's own repo, as the queue keys it. Unset: the loop is off. */
  factoryRepo: string | undefined;
  /** The operator's envelope. Unset: whatever envelope the queue already holds stays as it is. */
  envelope: StandingEnvelope | undefined;
  /** How long one window of the envelope lasts; null never resets. */
  periodMs: number | null;
  /** The job this worker is running. */
  currentJob: () => JobRecord | null;
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * Publish the operator's envelope to the queue and return the callback that
 * turns a job's blockers into one queued improvement job. Returns undefined
 * when the loop is off.
 *
 * The job's id comes from the job that failed, so a worker lost between minting
 * and finishing cannot queue a second one. Trouble minting is logged and goes no
 * further: the job that ran keeps its own outcome.
 */
export async function openImprovementLoop(opts: ImprovementLoopOptions): Promise<ImprovementMinter | undefined> {
  const { queue, store, factoryRepo, envelope } = opts;
  const now = opts.now ?? (() => Date.now());
  const log = opts.log ?? ((line: string) => console.log(line));

  if (factoryRepo === undefined) {
    log('[improvement] off: FACTORY_REPO_SLUG does not name the repo improvement work changes');
    return undefined;
  }
  if (envelope) {
    await queue.setEnvelope(factoryRepo, { limitUsd: envelope.spendCeilingUsd, periodMs: opts.periodMs });
  }

  return async (originId, blockers) => {
    const origin = opts.currentJob();
    if (origin?.id !== originId) {
      log(`[improvement] ${originId} is not this worker's job; its blockers were not queued`);
      return;
    }
    try {
      const run = { id: originId, repo: origin.repo };
      const commission = await improvementCommission(store, `improve-${originId}`, run, blockers);
      const bounded = envelope
        ? {
            ...commission,
            budget: envelope.budget,
            ...(envelope.perTreeCeilingUsd !== undefined ? { spendCeilingUsd: envelope.perTreeCeilingUsd } : {}),
          }
        : commission;
      const outcome = await queue.mintImprovement(origin, bounded, factoryRepo);
      log(`[improvement] ${originId}: ${outcome}`);
      if (outcome === 'queued') await recordRoutedBlockers(store, run, blockers, commission.id, now);
    } catch (err) {
      log(`[improvement] ${originId}: could not queue its blockers: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}

/**
 * The envelope the single daemon's listener may run improvement work under. Its
 * engine builds only in the repo it is bound to, so there is one only when that
 * repo is the factory's own.
 */
export function ownRepoEnvelope(
  envelope: StandingEnvelope | undefined,
  repo: { bound: string | null; factory: string | undefined },
  warn: (line: string) => void = (line) => console.warn(line),
): StandingEnvelope | undefined {
  if (envelope === undefined || (repo.factory !== undefined && repo.bound === repo.factory)) return envelope;
  warn(
    `[improvement] off: improvement work changes the factory's own repo (FACTORY_REPO_SLUG=${repo.factory ?? 'unset'}), ` +
      `and this daemon builds in ${repo.bound ?? 'a repo with no GitHub remote'}`,
  );
  return undefined;
}
