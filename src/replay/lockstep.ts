/**
 * Runs the engine in step with a recording: each goal's next move waits until the
 * recording reaches that goal, and each control-flow event the engine appends is
 * checked against the recorded one. Siblings ran concurrently, so the recorded
 * interleaving is imposed rather than compared; what is compared is that every
 * goal takes the same turns and that the engine can produce the recorded order.
 *
 * The first difference ends the replay. The engine is then left waiting on a
 * promise that never settles, because an error thrown into it would be caught and
 * turned into more behavior.
 */

import type { FactoryEvent } from '../contract/events.js';
import { describeControlFlow, isControlFlow, sameControlFlow } from './control-flow.js';
import { GoalTape, type RecordedEvent, type RecordedRun } from './recorded-run.js';

export type ReplayOutcome =
  /** The engine produced every recorded control-flow event. */
  | { kind: 'reproduced' }
  /** The engine did something else. `expected` is null when the recording had nothing more for the goal. */
  | { kind: 'diverged'; goalId: string; expected: RecordedEvent | null; actual: string }
  /** The engine's next move depends on an input the log does not hold. */
  | { kind: 'unrecorded'; goalId: string; expected: RecordedEvent; missing: string };

export interface LockstepResult {
  outcome: ReplayOutcome;
  /** How many control-flow events the engine reproduced. */
  reproduced: number;
}

/** Names the unrecorded input behind a mismatch, or undefined when the engine is to blame. */
export type ExplainMismatch = (expected: FactoryEvent, actual: FactoryEvent) => string | undefined;

/** A goal waiting for the recording to reach it. */
interface Waiter {
  intent: string;
  resume: () => void;
}

/**
 * How long the engine may make no move before the replay calls it stuck. Nothing
 * it awaits in a replay does real I/O, so a pause this long is not slowness.
 */
const STUCK_AFTER_MS = 250;

export class Lockstep {
  readonly #run: RecordedRun;
  readonly #explain: ExplainMismatch;
  readonly #tapes = new Map<string, GoalTape>();
  readonly #waiting = new Map<string, Waiter>();
  readonly #settle: (result: LockstepResult) => void;
  readonly result: Promise<LockstepResult>;
  #reproduced = 0;
  #stopped = false;
  #stuckTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(run: RecordedRun, explain: ExplainMismatch) {
    this.#run = run;
    this.#explain = explain;
    for (const [goalId, events] of eventsByGoal(run)) this.#tapes.set(goalId, new GoalTape(events));
    let settle!: (result: LockstepResult) => void;
    this.result = new Promise((resolve) => {
      settle = resolve;
    });
    this.#settle = settle;
  }

  tape(goalId: string): GoalTape {
    const existing = this.#tapes.get(goalId);
    if (existing !== undefined) return existing;
    const empty = new GoalTape([]);
    this.#tapes.set(goalId, empty);
    return empty;
  }

  /** Wait until the recording's next event belongs to this goal, or it has none left. */
  turn(goalId: string, intent: string): Promise<void> {
    if (this.#stopped) return new Promise(() => {});
    if (this.tape(goalId).next() === undefined) {
      return this.#run.complete ? Promise.resolve() : new Promise(() => {});
    }
    this.#watchForStall();
    if (this.#head()?.event.goalId === goalId) return Promise.resolve();
    return new Promise((resume) => {
      this.#waiting.set(goalId, { intent, resume });
    });
  }

  /** Check one appended event against the recording and move past it. */
  async record(event: FactoryEvent): Promise<void> {
    if (!isControlFlow(event)) return;
    await this.turn(event.goalId, `record ${describeControlFlow(event)}`);

    const tape = this.tape(event.goalId);
    const expected = tape.next();
    if (expected === undefined || !sameControlFlow(expected.event, event)) {
      return this.#mismatch(expected ?? null, event);
    }

    tape.advance();
    this.#reproduced++;
    this.#releaseHead();
  }

  /** The engine returned the root's report. */
  finished(): void {
    const head = this.#head();
    this.#stop(
      head === undefined
        ? { kind: 'reproduced' }
        : { kind: 'diverged', goalId: head.event.goalId, expected: head, actual: 'the tree finishes' },
    );
  }

  /** The engine threw out of the root. */
  threw(error: unknown): void {
    const head = this.#head();
    const message = error instanceof Error ? error.message : String(error);
    this.#stop({
      kind: 'diverged',
      goalId: head?.event.goalId ?? this.#run.root.id,
      expected: head ?? null,
      actual: `the engine throws: ${message}`,
    });
  }

  #head(): RecordedEvent | undefined {
    return this.#run.events[this.#reproduced];
  }

  #releaseHead(): void {
    const head = this.#head();
    if (head === undefined) {
      if (!this.#run.complete) this.#stop({ kind: 'reproduced' });
      return;
    }
    this.#watchForStall();
    const waiter = this.#waiting.get(head.event.goalId);
    this.#waiting.delete(head.event.goalId);
    waiter?.resume();
  }

  #mismatch(expected: RecordedEvent | null, event: FactoryEvent): Promise<never> {
    const missing = expected === null ? undefined : this.#explain(expected.event, event);
    this.#stop(
      expected !== null && missing !== undefined
        ? { kind: 'unrecorded', goalId: event.goalId, expected, missing }
        : { kind: 'diverged', goalId: event.goalId, expected, actual: describeControlFlow(event) },
    );
    return new Promise(() => {});
  }

  #watchForStall(): void {
    clearTimeout(this.#stuckTimer);
    this.#stuckTimer = setTimeout(() => this.#stuck(), STUCK_AFTER_MS);
  }

  /** The goal the recording turns to next never moved: the recorded order is out of reach. */
  #stuck(): void {
    const head = this.#head();
    if (head === undefined) return;
    const waiting = [...this.#waiting].map(([goalId, { intent }]) => `${goalId} is waiting to ${intent}`);
    this.#stop({
      kind: 'diverged',
      goalId: head.event.goalId,
      expected: head,
      actual: `the goal does not get this far${waiting.length > 0 ? `; ${waiting.join('; ')}` : ''}`,
    });
  }

  #stop(outcome: ReplayOutcome): void {
    if (this.#stopped) return;
    this.#stopped = true;
    clearTimeout(this.#stuckTimer);
    this.#settle({ outcome, reproduced: this.#reproduced });
  }
}

function eventsByGoal(run: RecordedRun): Map<string, RecordedEvent[]> {
  const byGoal = new Map<string, RecordedEvent[]>();
  for (const recorded of run.events) {
    const events = byGoal.get(recorded.event.goalId) ?? [];
    events.push(recorded);
    byGoal.set(recorded.event.goalId, events);
  }
  return byGoal;
}
