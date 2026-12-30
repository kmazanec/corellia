/**
 * Re-run today's engine over a recorded run. The recursion, attempt loop, step
 * loop, broker, gates, budgets, and milestone loop are the production ones; the
 * brain, the checks, the tools, the people, and the clock are the recording.
 *
 * The replay starts at the recursion, below the sandbox, so worktree handling and
 * the root's emission gate are not re-run.
 */

import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { Registry } from '../contract/goal-type.js';
import type { Report } from '../contract/report.js';
import { Broker } from '../engine/broker.js';
import { createRecursiveRunner } from '../engine/recursive-runner.js';
import { isToolGranted } from '../engine/step-loop-tools.js';
import type { TreeState } from '../engine/tree-spend.js';
import { DEFAULT_SENSITIVITY } from '../library/risk.js';
import { Lockstep, type LockstepResult } from './lockstep.js';
import { recordedGate, recordedPatterns, recordedResolution } from './recorded-answers.js';
import { RecordedBrain } from './recorded-brain.js';
import { recordedRoundChecks, withRecordedChecks } from './recorded-checks.js';
import { missingInput, type RecordedInputs } from './recorded-inputs.js';
import type { RecordedRun } from './recorded-run.js';
import { recordedTools } from './recorded-tools.js';
import { holdToRecordedSpend, recordedTime, recordedTreeState } from './recorded-tree-state.js';

export interface ReplayResult extends LockstepResult {
  run: RecordedRun;
  /** What the outcome takes for granted because the log is silent on it. */
  assumptions: string[];
}

/** Where the broker thinks the worktree is; paths are checked against it, never opened. */
const NO_WORKTREE = '/recorded-worktree';

export async function replayRun(run: RecordedRun, library: Registry): Promise<ReplayResult> {
  const assumptions: string[] = [];
  const tree = recordedTreeState(run);
  const inputsByGoal = new Map<string, RecordedInputs>();
  const inputsFor = (goalId: string): RecordedInputs => {
    const inputs = inputsByGoal.get(goalId) ?? openInputs({ run, goalId, lockstep, tree, assumptions });
    inputsByGoal.set(goalId, inputs);
    return inputs;
  };
  const lockstep = new Lockstep(run, (expected, actual) =>
    missingInput(inputsFor(actual.goalId), expected, actual),
  );

  const runGoal = replayRunner({ run, library, lockstep, tree, inputsFor });
  runGoal(run.root).then(
    () => lockstep.finished(),
    (error: unknown) => lockstep.threw(error),
  );
  return { run, assumptions, ...(await lockstep.result) };
}

function openInputs(params: {
  run: RecordedRun;
  goalId: string;
  lockstep: Lockstep;
  tree: TreeState;
  assumptions: string[];
}): RecordedInputs {
  const { run, goalId, lockstep, tree, assumptions } = params;
  const tape = lockstep.tape(goalId);
  return {
    tape,
    turn: async (intent) => {
      await lockstep.turn(goalId, intent);
      // The answer's own event comes first, and then the ceiling if it crossed it.
      holdToRecordedSpend(tree, tape.upcoming().slice(0, 2));
    },
    assume: (assumption) => assumptions.push(assumption),
    calls: new Map(),
    goldenCapture: run.goldenCapture,
    childrenDelivered: run.events.some(
      ({ event }) => event.type === 'emitted' && event.goalId.startsWith(`${goalId}/`) && event.report.artifact !== null,
    ),
    standIns: new Set(),
  };
}

/** The engine's recursion, with one runner per goal so each reads its own recording. */
function replayRunner(params: {
  run: RecordedRun;
  library: Registry;
  lockstep: Lockstep;
  tree: TreeState;
  inputsFor: (goalId: string) => RecordedInputs;
}): (goal: Goal, state?: TreeState) => Promise<Report> {
  const { run, lockstep, tree, inputsFor } = params;
  const tapeFor = (goalId: string) => lockstep.tape(goalId);
  const registry = withRecordedChecks(params.library, tapeFor);
  const store: EventStore = {
    append: async (event) => {
      await lockstep.record(event);
      holdToRecordedSpend(tree, tapeFor(event.goalId).upcoming().slice(0, 1));
    },
    list: async () => [],
  };
  const broker = ranWithoutBroker(run, registry)
    ? undefined
    : new Broker({ root: NO_WORKTREE, registry, store, tools: recordedTools(inputsFor) });

  const runGoal = (goal: Goal, state: TreeState = tree): Promise<Report> => {
    const tape = tapeFor(goal.id);
    return createRecursiveRunner({
      registry,
      brain: new RecordedBrain(inputsFor(goal.id)),
      store,
      sharedStore: undefined,
      memory: { query: async () => [] },
      now: () => recordedTime(run, tape),
      goldenCapture: run.goldenCapture,
      enforceToolCallBudget: false,
      sensitivity: DEFAULT_SENSITIVITY,
      onGate: async () => recordedGate(tape),
      onBrief: () => async (brief) => recordedResolution(tape, brief),
      patterns: recordedPatterns(tape),
      // The recorded split already holds whatever the coverage gate added to it.
      knowledge: undefined,
      effectiveBroker: () => broker,
      activeWorktree: () => undefined,
      externalWorld: () => undefined,
      checkContextFor: () => undefined,
      roundChecks: recordedRoundChecks(tapeFor),
      persistLeafKnowledge: async () => {},
      runChild: runGoal,
      decideSkillBlock: () => undefined,
      repoShapeHint: () => undefined,
    }).run(goal, state);
  };
  return runGoal;
}

/**
 * Whether the recorded engine had no broker: a goal granted tools then produces in
 * one call instead of a step loop. Every production engine has one.
 */
function ranWithoutBroker(run: RecordedRun, registry: Registry): boolean {
  const events = run.events.map(({ event }) => event);
  if (events.some((e) => e.type === 'step')) return false;
  const produced = new Set(events.filter((e) => e.type === 'produced').map((e) => e.goalId));
  return events.some(
    (e) =>
      e.type === 'goal-received' &&
      produced.has(e.goalId) &&
      registry.has(e.goal.type) &&
      isToolGranted(registry.get(e.goal.type).grants),
  );
}
