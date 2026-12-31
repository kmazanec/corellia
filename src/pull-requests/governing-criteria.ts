/**
 * The acceptance criteria that a job's last round was held to, read back from its
 * log (ADR-031, ADR-062): the checklist one of the root's children wrote, with
 * every probe that was moved where it was moved to. A job that revised a pull
 * request was also held to the criteria it was given, less those a reviewer
 * overruled (ADR-066), so what it was held to is what the next revision is given,
 * with word of what it did not meet.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import { withMovedAnchors } from '../engine/milestone/anchor-amendment.js';
import { isWellFormedCriterion, type AcceptanceCriterion } from '../library/acceptance-criteria.js';
import { criteriaHeldTo } from '../library/carried-criteria.js';
import { revisionOf } from '../library/revise-pr-spec.js';

export interface GoverningCriteria {
  /** Empty when the job never had any. */
  criteria: AcceptanceCriterion[];
  /**
   * The ids of those its last assessed round did not find met: all of them when no
   * round was. One that a round excused, because the job did not break it, is met.
   */
  unmet: string[];
}

/** `events` may hold other jobs' too. */
export function criteriaOf(events: Iterable<FactoryEvent>, rootGoalId: string): GoverningCriteria {
  const authors = new Set<string>();
  const moved = new Map<string, string>();
  let root: Goal | null = null;
  let criteria: AcceptanceCriterion[] = [];
  // A run freezes the first checklist it gets, and a job that runs again starts over.
  let frozen = false;
  let assessed: ReadonlySet<string> | null = null;
  for (const e of events) {
    if (e.type === 'goal-received' && e.goalId === rootGoalId) {
      root = e.goal;
      frozen = false;
      // Every run of a revision is held to what it was given, checklist or none.
      if (revisionOf(root) !== null) hold(criteriaHeldTo(root, null).criteria);
    } else if (e.type === 'goal-received' && e.goal.parentId === rootGoalId && e.goal.type === 'author-acceptance-criteria') authors.add(e.goalId);
    else if (e.type === 'emitted' && root !== null && !frozen && authors.has(e.goalId) && e.report.artifact !== null) {
      hold(criteriaHeldTo(root, e.report.artifact).criteria);
      frozen = true;
    } else if (e.type === 'criterion-amended' && e.goalId === rootGoalId) moved.set(e.criterionId, e.to);
    else if (e.type === 'round-assessed' && e.goalId === rootGoalId) assessed = new Set(e.diffDigest);
  }
  const isUnmet = ({ id }: AcceptanceCriterion) => assessed === null || assessed.has(`unmet:${id}`);
  return { criteria: withMovedAnchors(criteria, moved), unmet: criteria.filter(isUnmet).map((c) => c.id) };

  function hold(checklist: AcceptanceCriterion[]): void {
    criteria = checklist.filter(isWellFormedCriterion);
    moved.clear();
    // A round speaks of the checklist it was held to, and of no later one.
    assessed = null;
  }
}
