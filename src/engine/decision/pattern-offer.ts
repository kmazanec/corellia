/**
 * The two places a stored split meets a decision: offering it before the brain
 * decides, and holding a split to it afterwards when a person has signed it.
 */

import type { Decision } from '../../contract/decision.js';
import type { EventStore } from '../../contract/events.js';
import type { Goal } from '../../contract/goal.js';
import type { Registry } from '../../contract/goal-type.js';
import type { PatternStore, SplitPattern, SplitStep } from '../../contract/pattern.js';
import { renderSteps, splitSteps } from '../../flywheel/pattern-key.js';
import { memoStatus } from './context.js';
import { mendSplit } from './mend-split.js';

/**
 * The split to offer this goal, or null. A pattern that names a goal type this
 * worker does not have is not offered: the store serves workers that may run a
 * different library.
 */
export async function consultPatterns(params: {
  goal: Goal;
  goalShape: string;
  patterns: PatternStore | undefined;
  registry: Registry;
  store: EventStore;
  now: () => number;
}): Promise<SplitPattern | null> {
  const found = (await params.patterns?.match(params.goalShape)) ?? null;
  const pattern = found?.steps.every((step) => params.registry.has(step.type)) ? found : null;

  await params.store.append({
    type: 'pattern-consulted',
    at: params.now(),
    goalId: params.goal.id,
    shape: params.goalShape,
    status: memoStatus(pattern),
    ...(pattern !== null ? { pattern: pattern.shape } : {}),
  });
  return pattern;
}

/**
 * What to tell a brain whose split does not follow the signed one, or null when
 * there is nothing to say. A signature governs how a goal is split, not whether:
 * a satisfy or a block is left alone. One child where the signed split had several
 * still follows it, because how many a step needs depends on the size of the goal.
 */
export function signedSplitCorrection(
  pattern: SplitPattern | null,
  decision: Decision,
  target: { goal: Goal; registry: Registry; emptyTarget?: boolean },
): string | null {
  if (pattern?.status !== 'trusted' || decision.kind !== 'split') return null;
  const steps = splitSteps(mendSplit(decision.children, target).children);
  if (follows(steps, pattern.steps)) return null;
  return (
    `A person has signed the structure for splitting goals of this shape: ${renderSteps(pattern.steps)}. ` +
    `Your split was: ${steps.length > 0 ? renderSteps(steps) : 'not a runnable order'}. ` +
    `Return a split with the signed steps, written for this goal. ` +
    `If those steps cannot do this job, return the split that can.`
  );
}

function follows(steps: readonly SplitStep[], signed: readonly SplitStep[]): boolean {
  return (
    steps.length === signed.length &&
    steps.every((step, index) => {
      const expected = signed[index]!;
      return renderSteps([{ ...step, many: false }]) === renderSteps([{ ...expected, many: false }]) && (expected.many || !step.many);
    })
  );
}
