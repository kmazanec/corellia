/**
 * The two tree-wide backstops, spend and wall clock, as the recording had them.
 *
 * Both depend on more than the log's per-event figures: some calls are billed
 * without an event, and time passes between events. Where the recording shows a
 * backstop tripping, the replay supplies the spend or the time it tripped at, and
 * leaves it to today's rule to trip on that.
 */

import type { FactoryEvent } from '../contract/events.js';
import { comprehensionPurse } from '../engine/comprehension-purse.js';
import { createTreeState, DEFAULT_SPEND_CEILING_USD, type TreeState } from '../engine/tree-spend.js';
import type { GoalTape, RecordedRun } from './recorded-run.js';

export function recordedTreeState(run: RecordedRun): TreeState {
  const learning = comprehensionGoals(run);
  const firstTrip = (among: (goalId: string) => boolean): number =>
    run.events.find(({ event }) => tripsDeadline(event) && among(event.goalId))?.event.at ?? Number.POSITIVE_INFINITY;

  const deadline = startedAt(run) + run.root.budget.wallClockMs;
  // The deadline is set before the worktree is built, which the log does not time.
  const tree = createTreeState(
    run.root.spendCeilingUsd ?? DEFAULT_SPEND_CEILING_USD,
    Math.min(deadline, firstTrip((goalId) => !learning.has(goalId))),
  );
  // The purse's deadline is moved each time something is started on it. What that
  // left it is only seen when a goal runs out.
  if (learning.size > 0) comprehensionPurse(tree).deadline = firstTrip((goalId) => learning.has(goalId));
  return tree;
}

/** The goals that ran on the comprehension purse: the ones the coverage gate added to a split, and all below them. */
function comprehensionGoals(run: RecordedRun): ReadonlySet<string> {
  const learning = new Set<string>();
  for (const { event } of run.events) {
    if (event.type === 'decided' && event.decision.kind === 'split') {
      for (const child of event.decision.children) {
        if (child.comprehension) learning.add(`${event.goalId}/${child.localId}`);
      }
    }
    if (event.type === 'child-spawned' && learning.has(event.goalId)) learning.add(event.childId);
  }
  return learning;
}

/** Bring the spend up to what the recording measured, if a ceiling is what comes next. */
export function holdToRecordedSpend(tree: TreeState, next: readonly FactoryEvent[]): void {
  for (const event of next) {
    if (event.type === 'ceiling-reached') tree.spentUsd = Math.max(tree.spentUsd, event.spentUsd);
    if (event.type === 'budget-exhausted' && event.dimension === 'comprehension') {
      const purse = comprehensionPurse(tree);
      purse.spentUsd = Math.max(purse.spentUsd, purse.ceilingUsd);
    }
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
