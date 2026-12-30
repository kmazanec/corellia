/**
 * What the replay feeds one goal: its remaining recorded events, its turn in the
 * recorded order, and a note of every input it had to supply because the log does
 * not hold it. A mismatch that rests on such an input is the recording's limit,
 * not the engine's doing.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { GoalTape } from './recorded-run.js';
import type { RecordedToolCall } from './recorded-tools.js';

export interface RecordedInputs {
  tape: GoalTape;
  /** Wait for the recording to reach this goal. */
  turn(intent: string): Promise<void>;
  /** Report an assumption the outcome rests on. */
  assume(assumption: string): void;
  /** The recorded tool calls handed to the engine, by the key each carries in its args. */
  readonly calls: Map<string, RecordedToolCall>;
  /** Whether the integrate- and accept-edge verdicts were logged. */
  readonly goldenCapture: boolean;
  /** Whether a child of this goal reported an artifact in the round that led to `verdict`. */
  childrenDelivered(verdict: FactoryEvent): boolean;
  /** The inputs supplied by stand-in, and still in play. */
  standIns: Set<StandIn>;
}

export type StandIn =
  /** The current attempt's artifact; only a delivered one is in the log. */
  | 'artifact'
  /** The cause of a failed step call, inferred from what the engine did next. */
  | 'step-failure'
  /** The token usage of a produce call that left no event. */
  | 'usage'
  /** A verdict rendered with golden capture off. */
  | 'verdict';

/** The types a stale map is learned again by, outside the split that a gate added them to. */
const LEARNS_REPO: ReadonlySet<string> = new Set(['map-repo', 'deep-dive-region']);

/**
 * The unrecorded input behind a mismatch. Undefined means the log holds everything
 * the mismatching event depends on, so the engine's rules differ.
 */
export function missingInput(
  inputs: RecordedInputs,
  expected: FactoryEvent,
  actual: FactoryEvent,
): string | undefined {
  const { standIns } = inputs;
  const either = (matches: (event: FactoryEvent) => boolean) => matches(expected) || matches(actual);

  if (expected.type === 'judge-verdict' && expected.judgeType === 'split-structure' && expected.proposal === undefined) {
    return 'the split proposal that failed its structural check';
  }
  if (expected.type === 'judge-verdict' && expected.judgeType === 'judge-integration' && !inputs.childrenDelivered(expected)) {
    return 'the integrated artifact, which came from the worktree and not from a child report';
  }
  if (expected.type === 'blocked' && expected.brief.question.includes('returned an empty artifact')) {
    return "why the producer's artifact came back empty";
  }
  if (expected.type === 'criterion-amended') {
    return 'the source that showed where a stale anchor moved, which was read from the worktree';
  }
  if (either((e) => e.type === 'child-spawned' && e.childType === 'ground-fact')) {
    return 'the project record that decides which outside facts are looked up';
  }
  if (expected.type === 'child-spawned' && LEARNS_REPO.has(expected.childType) && actual.type !== 'child-spawned') {
    return 'the commit the repo had moved to, which put a map of it out of date before the work was integrated';
  }
  if (standIns.has('artifact') && either((e) => e.type === 'risk-classified' || e.type === 'gate-decision')) {
    return 'the artifact of an attempt that was not delivered, whose paths decide its risk';
  }
  if (standIns.has('usage') && either((e) => e.type === 'budget-exhausted' && e.dimension === 'tokens')) {
    return 'the token usage of a tournament candidate';
  }
  if (standIns.has('step-failure')) return 'why a step call failed';
  if (standIns.has('verdict')) return 'the integration and acceptance verdicts, which are logged only with golden capture on';
  return undefined;
}
