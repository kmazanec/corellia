/** The people and the pattern store, answering as the goal's next recorded event says they did. */

import type { DecisionBrief } from '../contract/decision.js';
import type { FactoryEvent } from '../contract/events.js';
import type { PatternStore } from '../contract/pattern.js';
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

/** The split memo the goal found, holding the split it went on to accept. */
export function recordedPatterns(tape: GoalTape): PatternStore {
  return {
    match: async (shape) => {
      const [consulted, ...after] = tape.upcoming();
      if (consulted?.type !== 'pattern-consulted' || consulted.status === 'none') return null;
      const accepted = after.find((e) => e.type === 'decided' && e.decision.kind === 'split');
      if (accepted?.type !== 'decided' || accepted.decision.kind !== 'split') return null;
      return { shape, decision: accepted.decision, status: consulted.status, uses: 0, successes: 0, failures: 0 };
    },
    record: async () => {},
    promote: async () => {},
    list: async () => [],
  };
}
