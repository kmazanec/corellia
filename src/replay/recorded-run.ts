/**
 * A recorded run, cut out of an event log: one commission of a root goal, from
 * the root's `goal-received` to the root's `emitted`, with every goal in its tree.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import { isControlFlow } from './control-flow.js';

export interface RecordedEvent {
  /** 1-based position in the whole log, so a report can point at the line. */
  position: number;
  event: FactoryEvent;
}

export interface RecordedRun {
  root: Goal;
  /** The tree's control-flow events, in log order. */
  events: RecordedEvent[];
  /** Whether the recording reaches the root's emission; a killed run's log stops short. */
  complete: boolean;
  /** Whether golden capture was on; the integrate- and accept-edge verdicts are logged only then. */
  goldenCapture: boolean;
}

/**
 * Every run in the log, in the order they began. A root appears once per time it
 * ran: a parked root that was answered runs again under the same id.
 */
export function recordedRuns(events: readonly FactoryEvent[]): RecordedRun[] {
  const received = new Set(events.filter((e) => e.type === 'goal-received').map((e) => e.goalId));
  return events.flatMap((event, start) =>
    event.type === 'goal-received' && isRoot(event.goal, received) ? [cutRun(events, start, event.goal)] : [],
  );
}

function isRoot(goal: Goal, received: ReadonlySet<string>): boolean {
  return goal.parentId === null || !received.has(goal.parentId);
}

function cutRun(events: readonly FactoryEvent[], start: number, root: Goal): RecordedRun {
  const restart = events.findIndex((e, i) => i > start && e.type === 'goal-received' && e.goalId === root.id);
  const stop = restart === -1 ? events.length : restart;
  const emission = events.findIndex((e, i) => i > start && i < stop && e.type === 'emitted' && e.goalId === root.id);
  const end = emission === -1 ? stop : emission + 1;

  const tree = new Set([root.id]);
  const recorded: RecordedEvent[] = [];
  let goldenCapture = false;
  for (let index = start; index < end; index++) {
    const event = events[index]!;
    if (event.type === 'goal-received' && event.goal.parentId !== null && tree.has(event.goal.parentId)) {
      tree.add(event.goalId);
    }
    if (!tree.has(event.goalId)) continue;
    // A child refused before it ran has no `goal-received`; its spawn names it.
    if (event.type === 'child-spawned') tree.add(event.childId);
    if (event.type === 'golden-candidate') goldenCapture = true;
    if (isControlFlow(event)) recorded.push({ position: index + 1, event });
  }
  return { root, events: recorded, complete: emission !== -1, goldenCapture };
}

/** Whether a child of `goalId` reported an artifact in the round that led to `verdict`: since the goal's last round began, if it runs rounds. */
export function childrenDelivered(run: RecordedRun, goalId: string, verdict: FactoryEvent): boolean {
  const events = run.events.map((recorded) => recorded.event);
  const before = events.slice(0, events.indexOf(verdict));
  const roundStart = before.map((e) => e.type === 'round-started' && e.goalId === goalId).lastIndexOf(true);
  return before
    .slice(roundStart + 1)
    .some((e) => e.type === 'emitted' && e.goalId.startsWith(`${goalId}/`) && e.report.artifact !== null);
}

/** One goal's recorded events, consumed as the replay reproduces them. */
export class GoalTape {
  readonly #events: RecordedEvent[];
  #position = 0;

  constructor(events: RecordedEvent[]) {
    this.#events = events;
  }

  /** The next recorded event, or undefined once the recording has nothing more for the goal. */
  next(): RecordedEvent | undefined {
    return this.#events[this.#position];
  }

  /** The events still to come, next first. */
  upcoming(): FactoryEvent[] {
    return this.#events.slice(this.#position).map((recorded) => recorded.event);
  }

  /** The events already reproduced, oldest first. */
  behind(): FactoryEvent[] {
    return this.#events.slice(0, this.#position).map((recorded) => recorded.event);
  }

  advance(): void {
    this.#position++;
  }
}
