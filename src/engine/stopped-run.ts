/** The last word in the log on a run something outside it stopped, for a person to act on. */

import { RECORDED_BRIEF_MS } from '../contract/decision.js';
import type { FactoryEvent } from '../contract/events.js';

export function stoppedRun(goalId: string, reason: string, at: number): FactoryEvent {
  return {
    type: 'blocked',
    at,
    goalId,
    brief: { question: reason, options: ['bounce'], links: [goalId], deadlineMs: RECORDED_BRIEF_MS, onTimeout: 'park' },
    resolution: 'bounce',
  };
}
