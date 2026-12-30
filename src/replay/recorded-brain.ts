/**
 * A brain that answers with what the recorded brain answered. The log holds the
 * consequence of each call rather than the call, so every answer is read off the
 * goal's next events: a `decided` event is what `decide` returned, a
 * `judge-verdict` is what `judge` returned.
 *
 * Asked for something the recording has no answer to, it gives a stand-in and lets
 * the engine carry on to the event it appends next. That event is what the replay
 * compares, so a call the recorded engine never made shows up there.
 */

import type { Brain, StepOutput } from '../contract/brain.js';
import { MalformedStepError, StepTransportError } from '../contract/brain.js';
import type { Decision } from '../contract/decision.js';
import type { FactoryEvent } from '../contract/events.js';
import { ZERO_USAGE, type Goal, type Metered } from '../contract/goal.js';
import type { Artifact } from '../contract/report.js';
import type { Verdict } from '../contract/verdict.js';
import { recordedArtifact } from './recorded-artifact.js';
import type { RecordedInputs } from './recorded-inputs.js';
import { recordedToolCalls } from './recorded-tools.js';

type EventOf<K extends FactoryEvent['type']> = Extract<FactoryEvent, { type: K }>;

type StepFailure = 'failed' | 'malformed' | 'transport';

const NAMED_STEP_FAILURE = /signature: "step-loop:(failed|malformed|transport)"/;
const CHILD_THREW = 'child threw: ';
const INTEGRATION_NOT_JUDGED = 'Integration eval could not run: ';

export class RecordedBrain implements Brain {
  readonly #inputs: RecordedInputs;
  /** The `decided` events whose usage was already charged; playing one again is free. */
  readonly #charged = new Set<FactoryEvent>();
  /** What the step loop last recovered from in place. */
  #recovered: StepFailure | undefined;
  /** The step an attempt began at after the one before it failed without an event. */
  #restartedAt: FactoryEvent | undefined;

  constructor(inputs: RecordedInputs) {
    this.#inputs = inputs;
  }

  async decide(): Promise<Metered<Decision>> {
    const upcoming = await this.#ask('decide');
    const next = upcoming[0];
    if (next?.type === 'judge-verdict' && next.proposal !== undefined) {
      return { value: { kind: 'split', children: next.proposal }, usage: ZERO_USAGE };
    }

    // A proposal the log does not hold is played by the one finally accepted. The
    // recorded verdicts, not the proposals, decide which candidate wins.
    const decided = upcoming.find((e): e is EventOf<'decided'> => e.type === 'decided');
    if (decided === undefined) return { value: { kind: 'satisfy' }, usage: ZERO_USAGE };
    const usage = this.#charged.has(decided) ? ZERO_USAGE : decided.usage ?? ZERO_USAGE;
    this.#charged.add(decided);
    return { value: decided.decision, usage };
  }

  async produce(goal: Goal): Promise<Metered<Artifact>> {
    const upcoming = await this.#ask('produce');
    const next = upcoming[0];
    if (next?.type === 'produced') {
      return { value: recordedArtifact(goal, upcoming.slice(1), this.#inputs), usage: next.usage };
    }
    // A tournament's later candidates are produced without an event of their own.
    this.#inputs.standIns.add('usage');
    return { value: recordedArtifact(goal, upcoming, this.#inputs), usage: ZERO_USAGE };
  }

  async judge(): Promise<Metered<Verdict>> {
    const upcoming = await this.#ask('judge');
    const next = upcoming[0];
    if (next?.type === 'judge-verdict') return { value: next.verdict, usage: next.usage ?? ZERO_USAGE };

    const refused = finalBlockers(upcoming).find((blocker) => blocker.startsWith(INTEGRATION_NOT_JUDGED));
    if (refused !== undefined) throw new Error(refused.slice(INTEGRATION_NOT_JUDGED.length));
    if (!this.#inputs.goldenCapture) this.#inputs.standIns.add('verdict');
    return { value: { pass: true, findings: [] }, usage: ZERO_USAGE };
  }

  async repair(goal: Goal): Promise<Metered<Artifact>> {
    const upcoming = await this.#ask('repair');
    const next = upcoming[0];
    if (next?.type === 'repair-applied') {
      const artifact = recordedArtifact(goal, upcoming.slice(1), this.#inputs);
      return { value: artifact, usage: next.usage ?? ZERO_USAGE };
    }
    // The engine logs a repair that succeeded and moves on from one that threw.
    this.#inputs.assume(`${goal.id}: no repair is recorded where the engine asks for one, so the call was taken to have failed`);
    throw new Error('the recorded repair failed');
  }

  async step(goal: Goal): Promise<StepOutput> {
    const upcoming = await this.#ask('take a step');
    const next = upcoming[0];
    if (next?.type === 'malformation-reprompt') throw this.#recoverableFailure(next);
    if (next !== undefined && next !== this.#restartedAt && failedWithoutEvent(this.#inputs.tape.behind(), next)) {
      throw this.#unloggedFailure(next);
    }

    if (next?.type !== 'step') {
      return { kind: 'artifact', artifact: recordedArtifact(goal, upcoming, this.#inputs), usage: ZERO_USAGE };
    }
    this.#inputs.standIns.delete('step-failure');
    const after = upcoming.slice(1);
    const usage = next.usage ?? ZERO_USAGE;
    return next.outputKind === 'artifact'
      ? { kind: 'artifact', artifact: recordedArtifact(goal, after, this.#inputs), usage }
      : { kind: 'tool-calls', calls: recordedToolCalls(after, this.#inputs), usage };
  }

  /** Wait for the goal's turn, then read its remaining events; a recorded crash throws again. */
  async #ask(what: string): Promise<FactoryEvent[]> {
    await this.#inputs.turn(`ask the brain to ${what}`);
    const upcoming = this.#inputs.tape.upcoming();
    const thrown = upcoming[0]?.type === 'emitted' ? upcoming[0].report.blockers[0] : undefined;
    if (thrown?.startsWith(CHILD_THREW)) throw new Error(thrown.slice(CHILD_THREW.length));
    return upcoming;
  }

  /** The failure the step loop recovers from in place, once an attempt. */
  #recoverableFailure({ detail }: EventOf<'malformation-reprompt'>): Error {
    this.#recovered = detail.includes('timed out') ? 'transport' : 'malformed';
    return stepFailure(this.#recovered, detail.includes('truncated'));
  }

  /**
   * A step that failed for good leaves no event, only what the engine did next. A
   * block on a repeated failure names the cause, and an attempt that simply began
   * again followed a transport fault. Otherwise a loop that had already recovered
   * once is taken to have hit the same failure twice.
   */
  #unloggedFailure(next: FactoryEvent): Error {
    const recovered = this.#recovered;
    this.#recovered = undefined;
    const named = next.type === 'blocked' ? NAMED_STEP_FAILURE.exec(next.brief.question)?.[1] : undefined;
    if (named !== undefined) return stepFailure(named as StepFailure, false);

    this.#inputs.standIns.add('step-failure');
    if (next.type !== 'step') return stepFailure(recovered ?? 'failed', false);
    this.#restartedAt = next;
    return stepFailure('transport', false);
  }
}

/** The blockers on the goal's next report. */
function finalBlockers(upcoming: FactoryEvent[]): string[] {
  return upcoming.find((e): e is EventOf<'emitted'> => e.type === 'emitted')?.report.blockers ?? [];
}

/** Whether the step the engine now asks for failed in the recording, which logs no such failure. */
function failedWithoutEvent(behind: FactoryEvent[], next: FactoryEvent): boolean {
  if (next.type === 'tier-escalated' || next.type === 'blocked') return true;
  if (next.type === 'budget-exhausted') return next.dimension === 'attempts';
  // Steps are numbered from zero in each attempt, so a lower number than the loop
  // has reached belongs to a new attempt.
  return next.type === 'step' && next.index < stepsInCurrentLoop(behind);
}

function stepsInCurrentLoop(behind: FactoryEvent[]): number {
  let steps = 0;
  for (const event of [...behind].reverse()) {
    if (!isStepLoopEvent(event)) break;
    if (event.type === 'step') steps++;
  }
  return steps;
}

function isStepLoopEvent(event: FactoryEvent): boolean {
  return (
    event.type === 'step' ||
    event.type === 'tool-call' ||
    event.type === 'malformation-reprompt' ||
    (event.type === 'budget-exhausted' && event.dimension === 'toolCalls')
  );
}

function stepFailure(cause: StepFailure, truncated: boolean): Error {
  const message = 'the recorded step failed';
  if (cause === 'transport') return new StepTransportError(message);
  if (cause === 'malformed') return new MalformedStepError(message, truncated);
  return new Error(message);
}
