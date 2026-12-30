/** The people and the pattern store, answering as the goal's next recorded event says they did. */

import type { DecisionBrief } from '../contract/decision.js';
import type { FactoryEvent } from '../contract/events.js';
import type { PatternStore, SplitStep } from '../contract/pattern.js';
import { patternKey, readPatternKey, splitSteps } from '../flywheel/pattern-key.js';
import type { GoalTape } from './recorded-run.js';

type BriefResolution = Extract<FactoryEvent, { type: 'blocked' }>['resolution'];

export function recordedGate(tape: GoalTape): 'granted' | 'denied' {
  const next = tape.next()?.event;
  return next?.type === 'gate-decision' ? next.resolution : 'denied';
}

export function recordedResolution(tape: GoalTape, brief: DecisionBrief): BriefResolution {
  const next = tape.next()?.event;
  return next?.type === 'blocked' ? next.resolution : brief.onTimeout;
}

/** The split the goal was offered. A log that does not name it is read as offering the split the goal went on to use. */
export function recordedPatterns(tape: GoalTape): PatternStore {
  return {
    match: async (goalShape) => {
      const [consulted, ...after] = tape.upcoming();
      if (consulted?.type !== 'pattern-consulted' || consulted.status === 'none') return null;
      const steps = readPatternKey(consulted.pattern ?? '')?.steps ?? stepsUsed(after);
      return { shape: patternKey(goalShape, steps), goalShape, steps, status: consulted.status, uses: 0, successes: 0, failures: 0 };
    },
    find: async () => null,
    record: async () => {},
    promote: async () => {},
    list: async () => [],
  };
}

function stepsUsed(events: FactoryEvent[]): SplitStep[] {
  const accepted = events.find((e) => e.type === 'decided' && e.decision.kind === 'split');
  return accepted?.type === 'decided' && accepted.decision.kind === 'split' ? splitSteps(accepted.decision.children) : [];
}
