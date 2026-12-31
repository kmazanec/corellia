/**
 * A knowledge refresh: one `map-repo` root that re-learns several categories
 * (ADR-055).
 *
 * The root's spec lists the categories. It maps nothing itself: the engine
 * splits it, without asking the brain, into one `map-repo` child per category,
 * and each child records its own artifact.
 */

import type { ChildPlan } from '../contract/decision.js';
import type { Goal } from '../contract/goal.js';
import { KNOWLEDGE_CATEGORIES, type KnowledgeCategory } from '../contract/knowledge.js';

export interface RefreshSpec {
  categories: KnowledgeCategory[];
  reason: string;
}

/** The categories a refresh spec lists, in the vocabulary's order; empty when `spec` is not a refresh. */
export function refreshCategories(spec: unknown): KnowledgeCategory[] {
  const listed = typeof spec === 'object' && spec !== null ? (spec as { categories?: unknown }).categories : undefined;
  return Array.isArray(listed) ? KNOWLEDGE_CATEGORIES.filter((c) => listed.includes(c)) : [];
}

/** True for a `map-repo` root that refreshes a list of categories rather than mapping one. */
export function isKnowledgeRefresh(goal: Pick<Goal, 'type' | 'parentId' | 'spec'>): boolean {
  return goal.type === 'map-repo' && goal.parentId === null && refreshCategories(goal.spec).length > 0;
}

/** One `map-repo` child per category the refresh lists. */
export function refreshChildren(goal: Pick<Goal, 'spec'>): ChildPlan[] {
  const { reason } = goal.spec as RefreshSpec;
  const categories = refreshCategories(goal.spec);
  return categories.map((category) => ({
    localId: `map-${category}`,
    type: 'map-repo',
    title: `Map repo: ${category}`,
    spec: { category, reason },
    scope: [],
    budgetShare: 1 / categories.length,
    dependsOn: [],
  }));
}
