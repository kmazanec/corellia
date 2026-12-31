import type { ChildPlan } from '../../contract/decision.js';
import type { Goal } from '../../contract/goal.js';
import type { GoalTypeDef } from '../../contract/goal-type.js';
import { scopeWithin } from '../../library/scope.js';

/**
 * Why a comprehension goal should read its region itself instead of running this
 * split, or null when the split divides the region. Its children's artifacts are
 * merged into one of the same kind (ADR-029), so another type has nothing to
 * contribute. A child as wide as its parent is the parent again, and splitting
 * can then repeat without ever reaching a leaf.
 */
export function undividedRegion(
  goal: Goal,
  typeDef: GoalTypeDef,
  children: readonly ChildPlan[],
): string | null {
  if (typeDef.family !== 'comprehend') return null;

  const foreign = children.find((child) => child.type !== goal.type);
  if (foreign !== undefined) {
    return `Child "${foreign.localId}" is a "${foreign.type}": a "${goal.type}" splits only into smaller "${goal.type}" goals`;
  }
  const whole = children.find((child) => scopeWithin(child.scope, goal.scope));
  if (whole !== undefined) {
    return `Child "${whole.localId}" covers the whole region again`;
  }
  return children.length < 2 ? 'One child does not divide the region' : null;
}
