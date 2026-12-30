/**
 * Which namespaces have gathered enough new memories to be worth consolidating.
 * Pure over the log, so an operator command, a scheduler, or a test can ask at
 * any time and get the same answer.
 */

import type { FactoryEvent } from '../contract/events.js';
import { foldMemoryLedger, namespaceOf, sameNamespace, type MemoryNamespace } from './ledger.js';

export const CONSOLIDATE_TYPE = 'consolidate-memory';

/** New memories in one namespace that make a consolidation worth its cost. */
export const CONSOLIDATE_AFTER = 8;

export interface NamespaceState extends MemoryNamespace {
  /** Memories in force now. */
  active: number;
  /** Memories written since the last completed consolidation began. */
  accrued: number;
  /** When that consolidation began; absent when there has been none. */
  lastConsolidatedAt?: number;
  due: boolean;
}

/** The state of every namespace that holds a memory. */
export function namespaceStates(events: readonly FactoryEvent[], after = CONSOLIDATE_AFTER): NamespaceState[] {
  const namespaces: MemoryNamespace[] = [];
  for (const { pointer } of foldMemoryLedger(events).active) {
    if (!namespaces.some((known) => sameNamespace(known, pointer))) namespaces.push(namespaceOf(pointer));
  }
  return namespaces.map((namespace) => namespaceState(events, namespace, after));
}

/**
 * Count what has accrued in one namespace. The count restarts where the last
 * completed consolidation began, not where it ended, since a memory written while
 * it ran was not in what it read. What a consolidation wrote is its result, not
 * new material, and a run that ended blocked settled nothing.
 */
export function namespaceState(
  events: readonly FactoryEvent[],
  namespace: MemoryNamespace,
  after = CONSOLIDATE_AFTER,
): NamespaceState {
  const runs = consolidationRuns(events);
  const last = runs.filter((run) => run.completed && sameNamespace(run.namespace, namespace)).at(-1);
  const runIds = new Set(runs.map((run) => run.goalId));
  const accrued = events
    .slice(last === undefined ? 0 : last.index)
    .filter(
      (event) =>
        event.type === 'memory-written' && sameNamespace(event.pointer, namespace) && !runIds.has(event.goalId),
    ).length;
  const active = foldMemoryLedger(events).active.filter((record) => sameNamespace(record.pointer, namespace)).length;
  return {
    ...namespace,
    active,
    accrued,
    ...(last !== undefined ? { lastConsolidatedAt: last.at } : {}),
    // One memory has nothing to be merged with, however often it was rewritten.
    due: accrued >= after && active >= 2,
  };
}

interface ConsolidationRun {
  goalId: string;
  namespace: MemoryNamespace;
  index: number;
  at: number;
  completed: boolean;
}

function consolidationRuns(events: readonly FactoryEvent[]): ConsolidationRun[] {
  const runs = new Map<string, ConsolidationRun>();
  for (const [index, event] of events.entries()) {
    if (event.type === 'goal-received' && event.goal.type === CONSOLIDATE_TYPE) {
      const spec = event.goal.spec as Partial<MemoryNamespace> | null;
      if (spec?.layer === undefined) continue;
      runs.set(event.goalId, {
        goalId: event.goalId,
        namespace: namespaceOf(spec as MemoryNamespace),
        index,
        at: event.at,
        completed: false,
      });
    } else if (event.type === 'emitted') {
      const run = runs.get(event.goalId);
      if (run !== undefined) run.completed = event.report.blockers.length === 0;
    }
  }
  return [...runs.values()];
}
