/**
 * The acceptance criteria that a job's last round was held to, read back from its
 * log (ADR-031, ADR-062): the checklist one of the root's children wrote, with
 * every probe that was moved where it was moved to.
 */

import type { FactoryEvent } from '../contract/events.js';
import { withMovedAnchors } from '../engine/milestone/anchor-amendment.js';
import { isWellFormedCriterion, parseAcceptanceCriteria, type AcceptanceCriterion } from '../library/acceptance-criteria.js';

/** Empty when the job never had any. `events` may hold other jobs' too. */
export function criteriaOf(events: Iterable<FactoryEvent>, rootGoalId: string): AcceptanceCriterion[] {
  const authors = new Set<string>();
  const moved = new Map<string, string>();
  let criteria: AcceptanceCriterion[] = [];
  // A run freezes the first checklist it gets, and a job that runs again starts over.
  let frozen = false;
  for (const e of events) {
    if (e.type === 'goal-received' && e.goalId === rootGoalId) frozen = false;
    else if (e.type === 'goal-received' && e.goal.parentId === rootGoalId && e.goal.type === 'author-acceptance-criteria') authors.add(e.goalId);
    else if (e.type === 'emitted' && !frozen && authors.has(e.goalId) && e.report.artifact !== null) {
      const parsed = parseAcceptanceCriteria(e.report.artifact);
      criteria = parsed.ok ? parsed.criteria.filter(isWellFormedCriterion) : [];
      moved.clear();
      frozen = true;
    } else if (e.type === 'criterion-amended' && e.goalId === rootGoalId) moved.set(e.criterionId, e.to);
  }
  return withMovedAnchors(criteria, moved);
}
