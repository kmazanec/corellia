import type { ChildPlan } from '../../contract/decision.js';
import type { Goal } from '../../contract/goal.js';
import type { GoalTypeDef } from '../../contract/goal-type.js';
import { scopeWithin } from '../../library/scope.js';

/**
 * Hold the children that write to the paths their parent may touch. A tree whose
 * diff leaves the root's scope is refused whole when it emits, so a child planned
 * outside it can only spend. Paths outside are dropped; a child left with none is
 * the planner's to re-think. Children that only read may look anywhere.
 */
export function holdWritesInScope(
  children: ChildPlan[],
  goal: Goal,
  resolveType: (type: string) => GoalTypeDef | undefined,
): { children: ChildPlan[]; problem: string | null } {
  let problem: string | null = null;
  const held = children.map((child) => {
    const writes = resolveType(child.type)?.grants.includes('fs.write') === true;
    if (!writes || child.scope.length === 0) return child;
    const scope = child.scope.filter((path) => scopeWithin(goal.scope, [path]));
    if (scope.length === child.scope.length) return child;
    if (scope.length > 0) return { ...child, scope };
    problem ??=
      `Child "${child.localId}" (type "${child.type}") would write ${child.scope.join(', ')}, ` +
      `outside this goal's scope (${goal.scope.join(', ')}). Plan the work inside it, or block and say which paths it needs.`;
    return child;
  });
  return { children: held, problem };
}
