import type { ChildPlan } from '../../contract/decision.js';
import type { Goal } from '../../contract/goal.js';
import type { Registry } from '../../contract/goal-type.js';
import { normalizeSplit } from '../split-validation.js';
import { sequenceScaffoldFirst } from './scaffold-first.js';
import { holdWritesInScope } from './writes-in-scope.js';

/**
 * Mend what is mechanically repairable in a proposed split: judge children,
 * budgetShares given as relative weights (five children at 1.0 each) rather than
 * fractions of the whole, writes outside this goal's scope, and missing waits on a
 * new project's scaffold. None is worth a re-decide. What cannot be mended comes back as `problem`.
 */
export function mendSplit(
  children: ChildPlan[],
  target: { goal: Goal; registry: Registry; emptyTarget?: boolean },
): { children: ChildPlan[]; problem: string | null } {
  const { registry } = target;
  const resolveType = (type: string) => (registry.has(type) ? registry.get(type) : undefined);
  const held = holdWritesInScope(normalizeSplit(children, resolveType), target.goal, resolveType);
  return held.problem !== null ? held : sequenceScaffoldFirst(held.children, target);
}
