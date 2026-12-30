/**
 * One job, one pull request, however often a queue has it run (ADR-064).
 *
 * A job runs again when its worker is lost or its question is answered. Each run
 * starts from the default branch on a branch of its own, so its work could reach
 * the pull request of an earlier run only by force, over commits people may have
 * reviewed or added to. So the first pull request stands, and later runs point at it.
 */

import type { EventStore } from '../contract/events.js';
import type { ToolImpl } from '../contract/tool.js';
import { isAttemptAt } from './tree-attempts.js';
import { sanitizeTreeId } from './worktree.js';

/** The pull request a run of this job opened, or null; `except` leaves out one run's own. */
export async function pullRequestOf(jobId: string, store: EventStore, except?: string): Promise<string | null> {
  const jobTree = sanitizeTreeId(jobId);
  for (const event of await store.list({ type: 'pr-opened' })) {
    if (event.type === 'pr-opened' && event.treeId !== except && isAttemptAt(jobTree, event.treeId)) return event.url;
  }
  return null;
}

/** `open_pr`, refused with the address when another run of the same job has opened one. */
export function onePerJob(openPr: ToolImpl, run: { rootGoalId: string; treeId: string; store: EventStore }): ToolImpl {
  return {
    def: openPr.def,
    async execute(goal, args) {
      const existing = await pullRequestOf(run.rootGoalId, run.store, run.treeId);
      if (existing === null) return openPr.execute(goal, args);
      return { ok: false, output: `${openPr.def.name}: an earlier run of this job already opened a pull request: ${existing}. It is the job's one pull request; report it.` };
    },
  };
}
