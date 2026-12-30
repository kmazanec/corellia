/**
 * What a job resumed away from its holder has lost (ADR-064).
 *
 * A parked job keeps its commission, its question, and the answer in the queue,
 * and everything it did in the event log. The files it had changed are only in
 * its worktree, on the disk of the worker it parked on. The answer sends it back
 * there while that worker lives; when it does not, the job runs on what is left,
 * and says so.
 */

import type { JobResume } from '../contract/jobs.js';
import { latestAttemptPath } from '../engine/tree-attempts.js';
import { sanitizeTreeId } from '../engine/worktree.js';

/** One sentence on the parked work that is out of reach, or null when nothing is. */
export function lostParkedWork(
  jobId: string,
  { parkedOn }: JobResume,
  here: { workerId: string; repoRoot: string },
): string | null {
  const treeIsHere = latestAttemptPath(here.repoRoot, sanitizeTreeId(jobId)) !== null;
  // Back on its holder with no worktree left, the job had changed nothing: only a clean, merged tree is ever tidied away.
  if (treeIsHere || parkedOn === undefined || parkedOn === here.workerId) return null;
  return (
    `The files this job had changed when it asked are on worker ${parkedOn}, which is gone, so they are not available. ` +
    'This run starts again from the default branch with the answer'
  );
}
