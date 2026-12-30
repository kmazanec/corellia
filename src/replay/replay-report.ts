/** Render one replay for the terminal: the verdict, the first difference, and what was not compared. */

import { describeControlFlow } from './control-flow.js';
import type { ReplayOutcome } from './lockstep.js';
import type { ReplayResult } from './replay-run.js';

/**
 * What a clean replay does not vouch for. The log holds what the brain, the checks,
 * and the tools concluded, not everything they saw.
 */
const NOT_COMPARED =
  'not compared: prompts, artifact and tool contents, timings, spend, and anything outside the engine (worktree, memory, knowledge)';

export function renderReplay(result: ReplayResult): string {
  const { run, outcome, reproduced, assumptions } = result;
  return [
    `${run.root.id} (${run.root.type}) — ${verdict(result, reproduced)}`,
    ...difference(outcome),
    ...assumptions.map((assumption) => `  assumed: ${assumption}`),
    `  ${NOT_COMPARED}`,
  ].join('\n');
}

function verdict({ run, outcome }: ReplayResult, reproduced: number): string {
  const total = run.events.length;
  switch (outcome.kind) {
    case 'reproduced':
      return run.complete
        ? `REPRODUCED: the engine takes the same path through all ${total} control-flow events`
        : `REPRODUCED as far as it goes: the recording stops after ${total} control-flow events, before the root reports`;
    case 'diverged':
      return `DIVERGED after ${reproduced} of ${total} control-flow events`;
    case 'unrecorded':
      return `STOPPED after ${reproduced} of ${total} control-flow events: the log does not hold ${outcome.missing}`;
  }
}

function difference(outcome: ReplayOutcome): string[] {
  if (outcome.kind === 'reproduced') return [];
  const { expected, goalId } = outcome;
  const recorded =
    expected === null
      ? 'nothing more for this goal'
      : `${describeControlFlow(expected.event)} (event ${expected.position} of the log)`;
  return [
    `  goal:     ${goalId}`,
    `  recorded: ${recorded}`,
    ...(outcome.kind === 'diverged' ? [`  now:      ${outcome.actual}`] : []),
  ];
}
