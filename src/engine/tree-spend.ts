import type { FactoryEvent } from '../contract/events.js';
import type { Usage } from '../contract/goal.js';
import type { FinishedSplit } from '../flywheel/settle-splits.js';

/**
 * Per-tree spend ceiling default (learning phase, ADR-017).
 * Applied at the root when Goal.spendCeilingUsd is absent.
 */
export const DEFAULT_SPEND_CEILING_USD = 15;

/**
 * Worst-case price constant for the conservative token-only ceiling fallback
 * (ADR-017). Used when an endpoint reports tokens but not cost.
 * Covers output-token worst-case for high-tier models (~$0.000025/token).
 * The fallback fires only on cost-silent endpoints; over-conservatism just
 * halts earlier, which is preferable to under-bounding real spend.
 */
export const WORST_CASE_PRICE_PER_TOKEN = 0.000025;

/**
 * Mutable tree-scoped accumulator for the two real-cost backstops — the dollar
 * ceiling and the wall-clock deadline (ADR-033: budget is a runaway backstop,
 * never a per-goal steer). Created once at the root run() call and passed by
 * reference through all recursive child runs so the whole tree shares one spend
 * counter and one deadline. Never subdivided: every goal in the tree checks the
 * SAME deadline, so a wide fan-out can no longer starve an individual leaf.
 */
export interface TreeState {
  /** Running total of reported costUsd across all brain calls in the tree. */
  spentUsd: number;
  /**
   * The dollar ceiling for this tree. When spentUsd reaches ceilingUsd the
   * tree halts via runBlock with a decision brief and a ceiling-reached event.
   */
  ceilingUsd: number;
  /**
   * Absolute wall-clock deadline (ms since epoch) for the whole tree, fixed at
   * the root from `now() + rootBudget.wallClockMs`. A goal blocks only when this
   * tree-wide deadline passes — the wall-clock is a runaway/stall backstop tied
   * to the root's real time grant, not a per-goal slice that shrinks with breadth.
   */
  deadline: number;
  /**
   * Set to true after the first 'ceiling-reached' event is emitted for this
   * tree. Prevents duplicate emission when concurrent branches all find the
   * ceiling tripped (ADR-017 one-in-flight exception: at most one event per
   * tree, not one per branch that trips it).
   */
  ceilingEmitted?: boolean;
  /** The splits whose children have reported, counted for the flywheel when the tree ends. */
  splits: FinishedSplit[];
  /**
   * The question of an authority gate this run cannot get past, whatever a later
   * round does (see `noteClosedGates`). The work behind it is not done, so the
   * tree ends with the round in hand.
   */
  closedGate?: string;
  /** What may be spent learning about the repo, once anything is (see `comprehensionPurse`). */
  comprehension?: TreeState;
  /** Why the tree may start nothing more: its credentials were refused, its job was lost, or its pull request moved. Null while it may go on. */
  stopped?: () => Error | null;
  /** The tree this is the purse of. What is spent from a purse is spent from its tree too. */
  within?: TreeState;
}

export function createTreeState(
  ceilingUsd = DEFAULT_SPEND_CEILING_USD,
  deadline = Number.POSITIVE_INFINITY,
): TreeState {
  return { spentUsd: 0, ceilingUsd, deadline, splits: [] };
}

/**
 * True once the tree's shared wall-clock deadline has passed. The single
 * enforcement point for wall-clock across every goal in the tree.
 */
export function hasReachedTreeDeadline(treeState: TreeState, now: number): boolean {
  return now >= treeState.deadline;
}

export function debitTreeState(treeState: TreeState, usage: Usage): void {
  if (treeState.within !== undefined) debitTreeState(treeState.within, usage);
  if (usage.costUsd !== undefined) {
    treeState.spentUsd += usage.costUsd;
    return;
  }

  // Conservative token-only fallback (ADR-017): when the endpoint reports
  // tokens but not cost, use the documented worst-case price constant to bound
  // spend. This prevents uncapped execution on cost-silent endpoints.
  const tokens = usage.promptTokens + usage.completionTokens;
  treeState.spentUsd += tokens * WORST_CASE_PRICE_PER_TOKEN;
}

/** What the calls logged in `events` count for against a ceiling, priced as {@link debitTreeState} prices them. */
export function debitedUsd(events: readonly FactoryEvent[]): number {
  const state = createTreeState();
  for (const event of events) {
    if ('usage' in event && event.usage !== undefined) debitTreeState(state, event.usage);
  }
  return state.spentUsd;
}

export function hasReachedSpendCeiling(treeState: TreeState): boolean {
  return (
    treeState.spentUsd >= treeState.ceilingUsd ||
    (treeState.within !== undefined && hasReachedSpendCeiling(treeState.within))
  );
}
