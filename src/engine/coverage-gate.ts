import type { ChildPlan } from '../contract/decision.js';
import type { GoalTypeDef } from '../contract/goal-type.js';
import type { KnowledgeCategory } from '../contract/knowledge.js';
import type { MissingRequirement } from '../library/coverage.js';
import { renormalizeShares, validateSplit } from './split-validation.js';

/**
 * Encode a missing requirement into the gate-checked event's missing[] string
 * format.
 *
 * Encoding:
 *   - Category miss:  "<category>"
 *   - Region miss:    "<category>:<region>"
 */
export function encodeMissing(missing: MissingRequirement): string {
  return missing.region !== undefined
    ? `${missing.category}:${missing.region}`
    : missing.category;
}

export function filterMissingCoveredByRefresh(
  missing: MissingRequirement[],
  refreshedCategories: ReadonlySet<KnowledgeCategory>,
): MissingRequirement[] {
  return missing.filter((item) => !refreshedCategories.has(item.category));
}

/** Encode a refresh the checkpoint asked for into the same event's missing[]. */
export function encodeRefresh(child: ChildPlan): string {
  return `refresh:${child.type}:${child.localId}`;
}

/** Put `comprehension` ahead of the split's own children, each of which waits for the pieces that concern it. */
export function injectCoverageChildren(params: {
  children: ChildPlan[];
  comprehension: ChildPlan[];
  resolveType?: (type: string) => GoalTypeDef | undefined;
}): ChildPlan[] {
  if (params.comprehension.length === 0) return params.children;

  const injected = params.comprehension.map((child) => ({ ...child, dependsOn: [], comprehension: true as const }));
  const rawAugmented: ChildPlan[] = [
    ...injected,
    ...params.children.map((child) => ({
      ...child,
      dependsOn: [...child.dependsOn, ...depsForChild(child, injected)],
    })),
  ];

  const augmented = renormalizeShares(rawAugmented);
  const error = validateSplit(augmented, params.resolveType);
  if (error !== null) {
    throw new Error(`coverage-gate-invalid-split:${error}`);
  }

  return augmented;
}

function depsForChild(child: ChildPlan, injected: ChildPlan[]): string[] {
  return injected
    .filter((candidate) => candidate.scope.length === 0 || scopesOverlap(child.scope, candidate.scope))
    .map((candidate) => candidate.localId);
}

function scopesOverlap(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return true;
  const norm = (path: string): string => path.replace(/\/+$/, '');
  return a.some((left) => {
    const leftNorm = norm(left);
    return b.some((right) => {
      const rightNorm = norm(right);
      return (
        leftNorm === rightNorm ||
        leftNorm.startsWith(`${rightNorm}/`) ||
        rightNorm.startsWith(`${leftNorm}/`)
      );
    });
  });
}
