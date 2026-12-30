/**
 * What a goal tree has spent, measured from its own events.
 */

import type { EventStore, FactoryEvent } from '../contract/events.js';
import { costSummary } from './projections.js';

/**
 * The measured USD in `events`, read from the same usage-bearing events the
 * per-tree dollar ceiling debits (ADR-017). An endpoint that reports no cost
 * contributes nothing, so a total can fall short of the bill but never exceed it.
 */
export function measuredUsd(events: FactoryEvent[]): number {
  return costSummary(events).tree.costUsd ?? 0;
}

/**
 * The measured USD the tree rooted at `rootId` has spent so far. Every goal in
 * a tree carries the root's id as a path prefix, so the tree is the root plus
 * everything under `<rootId>/`.
 */
export async function treeSpendUsd(store: EventStore, rootId: string): Promise<number> {
  const all = await store.list();
  return measuredUsd(all.filter((e) => e.goalId === rootId || e.goalId.startsWith(`${rootId}/`)));
}
