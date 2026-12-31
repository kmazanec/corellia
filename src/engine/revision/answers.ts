/** What a revision has answered, read back from the log, so that a run of it that died is not repeated to the reviewer. */

import type { EventStore, FactoryEvent } from '../../contract/events.js';
import type { ReviewItem, RevisePrSpec } from '../../contract/pull-request.js';

export type RecordedAnswer = Extract<FactoryEvent, { type: 'review-item-answered' }>;

/**
 * The answers this revision has given, by item id. Only its own count: a check that
 * fails again after an earlier revision answered it has the same id.
 */
export async function recordedAnswers(rootGoalId: string, store: EventStore): Promise<Map<string, RecordedAnswer>> {
  const answers = new Map<string, RecordedAnswer>();
  for (const event of await store.list({ type: 'review-item-answered' })) {
    if (event.type !== 'review-item-answered') continue;
    if (event.goalId === rootGoalId || event.goalId.startsWith(`${rootGoalId}/`)) answers.set(event.item, event);
  }
  return answers;
}

/** The items nobody has been given an answer to yet. */
export async function unansweredItems(rootGoalId: string, { items }: RevisePrSpec, store: EventStore): Promise<ReviewItem[]> {
  const answers = await recordedAnswers(rootGoalId, store);
  return items.filter(({ id }) => !answers.has(id));
}
