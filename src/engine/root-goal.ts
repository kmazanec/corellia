/** The goal a tree was commissioned with, read back from the event log. */

import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';

export async function rootGoal(store: EventStore, rootGoalId: string): Promise<Goal | undefined> {
  for (const event of await store.list({ type: 'goal-received' })) {
    if (event.type === 'goal-received' && event.goal.id === rootGoalId) return event.goal;
  }
  return undefined;
}
