/**
 * The commission that turns a run's blockers into one improvement goal
 * (ADR-027), and the events that record the hand-over.
 */

import type { CommissionInput } from '../contract/brief.js';
import type { EventStore } from '../contract/events.js';
import { runEvidence } from './run-evidence.js';

/** The run whose blockers are being routed. */
export interface OriginatingRun {
  /** Its commission id, which is also its root goal's id. */
  id: string;
  /** The repo it ran on, when that may differ from the factory's own. */
  repo?: string;
}

/**
 * One `improve-factory` commission carrying every blocker `run` ended with, so
 * a noisy run yields one improvement tree rather than a storm. The goal judges
 * for itself whether the lesson is general; this only routes.
 */
export async function improvementCommission(
  store: EventStore,
  id: string,
  run: OriginatingRun,
  blockers: string[],
): Promise<CommissionInput> {
  const evidence = await runEvidence(store, run.id);
  return {
    id,
    rootType: 'improve-factory',
    title: `Improve factory: blockers from ${run.id}`,
    spec: {
      description:
        `The factory run ${run.id}${run.repo !== undefined ? ` on ${run.repo}` : ''} ended with these blockers:\n` +
        blockers.map((b) => `- ${b}`).join('\n') +
        `\n\nWhat its event log shows going wrong, oldest first:\n${evidence || '(no failures logged)'}`,
      originatingGoalId: run.id,
      ...(run.repo !== undefined ? { originatingRepo: run.repo } : {}),
      blockers,
      eventLogPointer: run.id,
    },
    // Which files need the fix is this goal's own decision; its children carry the scopes.
    scope: [],
    // Enough for an implement child and a PR; an operator's envelope sets its own.
    budget: { attempts: 3, tokens: 200_000, toolCalls: 200, wallClockMs: 1_800_000 },
    intent: 'production',
  };
}

/** The repo whose run improvement work answers, or null when its commission does not say. */
export const originatingRepo = (commission: CommissionInput): string | null => said(commission, 'originatingRepo');

/** The run improvement work answers, by its commission id, or null when its commission does not say. */
export const originatingRun = (commission: CommissionInput): string | null => said(commission, 'originatingGoalId');

/** A revision of the pull request that an improvement job opened answers the same run, which is in what it was commissioned to revise. */
function said({ spec }: CommissionInput, member: 'originatingRepo' | 'originatingGoalId'): string | null {
  const { commissioned } = spec as { commissioned?: { spec?: unknown } };
  const about = (commissioned?.spec ?? spec) as Record<string, unknown> | null;
  const value = about?.[member];
  return typeof value === 'string' ? value : null;
}

/** Record that each of `run`'s blockers was routed to `commissionId`. */
export async function recordRoutedBlockers(
  store: EventStore,
  run: OriginatingRun,
  blockers: string[],
  commissionId: string,
  now: () => number,
): Promise<void> {
  for (const blocker of blockers) {
    await store.append({ type: 'blocker-routed', at: now(), goalId: run.id, blocker, commissionId });
  }
}

/** Improvement work: it yields to product work, and its own failures mint nothing further. */
export function isImprovementCommission(input: CommissionInput): boolean {
  return input.rootType === 'improve-factory';
}
