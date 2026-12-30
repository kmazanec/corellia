/**
 * The acceptance criteria that a job's last round was held to, read back from its
 * log (ADR-031, ADR-062): the checklist one of the root's children wrote, with
 * every probe that was moved where it was moved to. A job that revised a pull
 * request was also held to the criteria it was given, less those a reviewer
 * overruled (ADR-066), so what it was held to is what the next revision is given.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import { withMovedAnchors } from '../engine/milestone/anchor-amendment.js';
import { isWellFormedCriterion, type AcceptanceCriterion } from '../library/acceptance-criteria.js';
import { criteriaHeldTo } from '../library/carried-criteria.js';
import { revisionOf } from '../library/revise-pr-spec.js';

/** Empty when the job never had any. `events` may hold other jobs' too. */
export function criteriaOf(events: Iterable<FactoryEvent>, rootGoalId: string): AcceptanceCriterion[] {
  const authors = new Set<string>();
  const moved = new Map<string, string>();
  let root: Goal | null = null;
  let criteria: AcceptanceCriterion[] = [];
  // A run freezes the first checklist it gets, and a job that runs again starts over.
  let frozen = false;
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
  }
  return withMovedAnchors(criteria, moved);

  function hold(checklist: AcceptanceCriterion[]): void {
    criteria = checklist.filter(isWellFormedCriterion);
    moved.clear();
  }
}
