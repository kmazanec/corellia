/**
 * How each goal went, and the same rolled up by goal type: how often a type
 * works the first time, what it spends, and how often it stops. This is the
 * operator's reading of the log. {@link traceStats} counts verdicts and repairs
 * by type; telling a clean first try from a rescued one needs them by goal.
 */

import type { FactoryEvent } from '../contract/events.js';
import { isJudged } from '../contract/verdict.js';
import { projectGoalTree, type GoalState, type GoalTreeNode } from './goal-tree.js';
import { costSummary } from './projections.js';

export interface GoalRun {
  goalId: string;
  goalType: string;
  startedAt: number;
  state: GoalState;
  /** The first attempt, and one more for each repair, move up a tier, later round, and restart. */
  attempts: number;
  /** Moves to a stronger model tier. */
  escalations: number;
  /**
   * Delivered in one attempt, with every verdict on the way a pass and nobody
   * asked for help. A rejected candidate counts as a failing verdict even when
   * another candidate of the same attempt won.
   */
  firstTry: boolean;
  /** What the goal's own model calls cost; its children's are their own. Null when none was reported. */
  costUsd: number | null;
}

/** The runs of one goal type. */
export interface GoalTypeRecord {
  goalType: string;
  runs: number;
  /** Runs that ended, delivered or not. The first-try rate is `firstTry` over these. */
  finished: number;
  firstTry: number;
  attempts: number;
  escalations: number;
  /** Runs that stopped without delivering: ended with a blocker, or parked on a question. */
  blocked: number;
  costUsd: number | null;
}

interface Tally {
  attempts: number;
  escalations: number;
  stumbled: boolean;
}

/** One {@link GoalRun} per goal in the log, in tree order. */
export function goalRuns(events: FactoryEvent[]): GoalRun[] {
  const tallies = tallyByGoal(events);
  const spend = costSummary(events).byGoal;
  return projectGoalTree(events).flatMap(withDescendants).map((node) => {
    const { attempts, escalations, stumbled } = tallies.get(node.goalId)!;
    return {
      goalId: node.goalId,
      goalType: node.goalType,
      startedAt: node.startedAt,
      state: node.state,
      attempts,
      escalations,
      firstTry: node.state === 'done' && attempts === 1 && !stumbled,
      costUsd: spend[node.goalId]?.costUsd ?? null,
    };
  });
}

/** Roll `runs` up by goal type: the most-run type first, then by name. */
export function recordByGoalType(runs: Iterable<GoalRun>): GoalTypeRecord[] {
  const byType = new Map<string, GoalTypeRecord>();
  for (const run of runs) {
    const record = byType.get(run.goalType) ?? emptyRecord(run.goalType);
    byType.set(run.goalType, record);
    record.runs += 1;
    record.attempts += run.attempts;
    record.escalations += run.escalations;
    if (run.firstTry) record.firstTry += 1;
    if (run.state !== 'running' && run.state !== 'parked') record.finished += 1;
    if (run.state !== 'running' && run.state !== 'done') record.blocked += 1;
    if (run.costUsd !== null) record.costUsd = (record.costUsd ?? 0) + run.costUsd;
  }
  return [...byType.values()].sort((a, b) => b.runs - a.runs || a.goalType.localeCompare(b.goalType));
}

function tallyByGoal(events: readonly FactoryEvent[]): Map<string, Tally> {
  const tallies = new Map<string, Tally>();
  for (const e of events) {
    const tally = tallies.get(e.goalId);
    if (tally !== undefined) count(tally, e);
    else if (e.type === 'goal-received') tallies.set(e.goalId, { attempts: 1, escalations: 0, stumbled: false });
  }
  return tallies;
}

function count(tally: Tally, e: FactoryEvent): void {
  switch (e.type) {
    case 'goal-received':
    case 'repair-applied':
      tally.attempts += 1;
      return;
    case 'tier-escalated':
      tally.attempts += 1;
      tally.escalations += 1;
      return;
    case 'round-started':
      if (e.round > 0) tally.attempts += 1;
      return;
    case 'deterministic-checked':
    case 'judge-verdict':
      if (!e.verdict.pass && isJudged(e.verdict)) tally.stumbled = true;
      return;
    case 'blocked':
      tally.stumbled = true;
      return;
    default:
      return;
  }
}

function withDescendants(node: GoalTreeNode): GoalTreeNode[] {
  return [node, ...node.children.flatMap(withDescendants)];
}

function emptyRecord(goalType: string): GoalTypeRecord {
  return { goalType, runs: 0, finished: 0, firstTry: 0, attempts: 0, escalations: 0, blocked: 0, costUsd: null };
}
