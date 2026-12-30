/**
 * The two tree-wide backstops, spend and wall clock, as the recording had them.
 *
 * Both depend on more than the log's per-event figures: some calls are billed
 * without an event, and time passes between events. Where the recording shows a
 * backstop tripping, the replay supplies the spend or the time it tripped at, and
 * leaves it to today's rule to trip on that.
 */

import type { FactoryEvent } from '../contract/events.js';
import { createTreeState, DEFAULT_SPEND_CEILING_USD, type TreeState } from '../engine/tree-spend.js';
import type { GoalTape, RecordedRun } from './recorded-run.js';

export function recordedTreeState(run: RecordedRun): TreeState {
  const deadline = startedAt(run) + run.root.budget.wallClockMs;
  const firstTrip = run.events.find(({ event }) => tripsDeadline(event))?.event.at ?? Number.POSITIVE_INFINITY;
  // The deadline is set before the worktree is built, which the log does not time.
  return createTreeState(run.root.spendCeilingUsd ?? DEFAULT_SPEND_CEILING_USD, Math.min(deadline, firstTrip));
}

/** Bring the tree's spend up to what the recording measured, if the ceiling is what comes next. */
export function holdToRecordedSpend(tree: TreeState, next: readonly FactoryEvent[]): void {
  for (const event of next) {
    if (event.type === 'ceiling-reached') tree.spentUsd = Math.max(tree.spentUsd, event.spentUsd);
  }
}

/** The goal's clock: its last event's time, or the deadline's when the goal is about to run out. */
export function recordedTime(run: RecordedRun, tape: GoalTape): number {
  const next = tape.next()?.event;
  if (next !== undefined && tripsDeadline(next)) return next.at;
  return tape.behind().at(-1)?.at ?? startedAt(run);
}

function startedAt(run: RecordedRun): number {
  return run.events[0]?.event.at ?? 0;
}

function tripsDeadline(event: FactoryEvent): boolean {
  return (
    (event.type === 'budget-exhausted' && event.dimension === 'wallClockMs') ||
    (event.type === 'round-assessed' && event.outcome === 'halt-deadline')
  );
}
