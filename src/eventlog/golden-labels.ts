/**
 * Which exogenous outcome covers a goal (ADR-024).
 *
 * An operator labels what they can see: a merged or rejected tree, named by its
 * root goal. The judge verdicts that outcome grades are recorded on the goals
 * underneath. So a label covers the labelled goal and everything recorded below
 * it, and a label placed nearer to a verdict (on one module of the tree, say)
 * takes precedence over one placed above it.
 *
 * Parentage is what the log recorded (`goal.parentId` on `goal-received`), never
 * the shape of a goal id.
 */

import type { FactoryEvent } from '../contract/events.js';

/**
 * The exogenous ground-truth outcome from a `golden-label` event: the outcome
 * itself, who or what delivered it, and optional context.
 */
export interface GoldenLabel {
  outcome: 'merged' | 'rejected' | 'confirmed' | 'refuted';
  source: string;
  note?: string;
  at: number;
}

/**
 * Index the log's labels and return the lookup for one goal: its own label if it
 * has one, else the nearest labelled ancestor's, else undefined. The last label
 * appended to a goal is the one that counts, so labelling again corrects.
 */
export function labelsBySubtree(events: readonly FactoryEvent[]): (goalId: string) => GoldenLabel | undefined {
  const labels = new Map<string, GoldenLabel>();
  const parents = new Map<string, string | null>();
  for (const e of events) {
    if (e.type === 'golden-label') {
      labels.set(e.goalId, {
        outcome: e.outcome,
        source: e.source,
        at: e.at,
        ...(e.note !== undefined ? { note: e.note } : {}),
      });
    } else if (e.type === 'goal-received') {
      parents.set(e.goalId, e.goal.parentId);
    }
  }

  return (goalId) => {
    const visited = new Set<string>();
    let current: string | null = goalId;
    while (current !== null && !visited.has(current)) {
      const label = labels.get(current);
      if (label !== undefined) return label;
      visited.add(current);
      current = parents.get(current) ?? null;
    }
    return undefined;
  };
}
