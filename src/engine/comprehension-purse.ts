/**
 * What a tree may spend learning about its repo before it does the work it was
 * commissioned for.
 *
 * The coverage gate adds that learning on its own authority, so it is held to a
 * share of what the commission was given: a purse inside the tree's, with a
 * dollar ceiling and a deadline of its own. Only what the purse can be expected to
 * pay for is started, and what is started stops when the purse is empty, whatever
 * the estimate was. What is left of the tree's ceiling is the work's.
 */

import type { ChildPlan } from '../contract/decision.js';
import { hasReachedSpendCeiling, type TreeState } from './tree-spend.js';

/** The part of a tree's dollar ceiling, and of the time it has left, that learning may use. */
const SHARE = 1 / 3;

/** What one piece of learning is expected to cost. A map reads across a whole repo, a dive reads one region. */
const MAP_USD = 0.5;
const DIVE_USD = 0.15;

/** Less time than this is not enough to read anything and write down what it says. */
const LEAST_MS = 2 * 60_000;

/** The purse of `tree`, or of the tree that `tree` is itself the purse of. */
export function comprehensionPurse(tree: TreeState): TreeState {
  if (tree.within !== undefined) return tree;
  return (tree.comprehension ??= {
    spentUsd: 0,
    ceilingUsd: tree.ceilingUsd * SHARE,
    deadline: tree.deadline,
    splits: tree.splits,
    within: tree,
  });
}

/**
 * The leading `plans` the purse can pay for, and the time they have to run. Plans
 * run side by side, so each batch has the same share of the time left, however
 * many there are.
 */
export function affordableComprehension(tree: TreeState, plans: readonly ChildPlan[], now: number): ChildPlan[] {
  const purse = comprehensionPurse(tree);
  const whole = purse.within ?? tree;
  const timeShare = (whole.deadline - now) * SHARE;
  if (hasReachedSpendCeiling(purse) || timeShare < LEAST_MS) return [];

  let left = Math.min(purse.ceilingUsd - purse.spentUsd, (whole.ceilingUsd - whole.spentUsd) * SHARE);
  const taken = plans.filter((plan) => {
    const cost = plan.type === 'deep-dive-region' ? DIVE_USD : MAP_USD;
    if (cost > left) return false;
    left -= cost;
    return true;
  });
  if (taken.length > 0) purse.deadline = now + timeShare;
  return taken;
}

/** Whether it is the purse that ran out, with the tree's own ceiling not yet reached. */
export function onlyPurseIsEmpty(treeState: TreeState): boolean {
  return treeState.within !== undefined && !hasReachedSpendCeiling(treeState.within);
}
