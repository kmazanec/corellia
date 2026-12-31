/**
 * What one run did, projected from the event log: the evidence an iteration
 * record keeps once the run's own log has been archived or lost.
 *
 * A pure fold over the root goal's tree. Nothing here is written by a model.
 */

import type { FactoryEvent } from '../contract/events.js';
import { projectGoalTree, type GoalTreeNode } from './goal-tree.js';
import { costSummary } from './projections.js';

type RoundOutcome = Extract<FactoryEvent, { type: 'round-assessed' }>['outcome'];

export interface Tally {
  name: string;
  passed: number;
  failed: number;
}

export interface RunEvidence {
  /** Goals below and including the root, by type, in the order each type first ran. */
  goals: { type: string; count: number; blocked: number }[];
  /** Null when no provider reported a price, which is not the same as free. */
  spentUsd: number | null;
  tokens: number;
  /** From the first event of the tree to the last. */
  elapsedMs: number;
  rounds: { round: number; passing: number; total: number; outcome: RoundOutcome }[];
  /** Deterministic checks first, then one row per judge type. */
  verdicts: Tally[];
  repairs: number;
  escalations: number;
  /** Each goal that blocked, with the first reason it gave; a parent blocked only by its children is left out. */
  blockers: { title: string; type: string; reason: string }[];
  pullRequests: string[];
}

export function projectRunEvidence(events: readonly FactoryEvent[], rootGoalId: string): RunEvidence {
  const nodes = treeNodes(events, rootGoalId);
  const ids = new Set(nodes.map((n) => n.goalId));
  const inTree = events.filter((e) => e.goalId === rootGoalId || ids.has(e.goalId) || e.goalId.startsWith(`${rootGoalId}/`));
  const cost = costSummary(inTree).tree;
  const times = inTree.map((e) => e.at);

  return {
    goals: goalsByType(nodes),
    spentUsd: cost.costUsd ?? null,
    tokens: cost.promptTokens + cost.completionTokens,
    elapsedMs: times.length === 0 ? 0 : times.reduce((a, b) => Math.max(a, b)) - times.reduce((a, b) => Math.min(a, b)),
    rounds: inTree.flatMap((e) =>
      e.type === 'round-assessed'
        ? [{ round: e.round, passing: e.passingCount, total: e.criteriaTotal, outcome: e.outcome }]
        : [],
    ),
    verdicts: verdictTallies(inTree),
    repairs: inTree.filter((e) => e.type === 'repair-applied').length,
    escalations: inTree.filter((e) => e.type === 'tier-escalated').length,
    blockers: blockedGoals(inTree, nodes),
    pullRequests: [...new Set(inTree.flatMap((e) => (e.type === 'pr-opened' ? [e.url] : [])))],
  };
}

/** The root's node and everything below it, parents before children. */
function treeNodes(events: readonly FactoryEvent[], rootGoalId: string): GoalTreeNode[] {
  const flatten = (node: GoalTreeNode): GoalTreeNode[] => [node, ...node.children.flatMap(flatten)];
  const root = projectGoalTree(events).flatMap(flatten).find((n) => n.goalId === rootGoalId);
  return root === undefined ? [] : flatten(root);
}

function isBlocked(node: GoalTreeNode): boolean {
  return node.state === 'failed' || node.state === 'blocked';
}

function goalsByType(nodes: readonly GoalTreeNode[]): RunEvidence['goals'] {
  const rows = new Map<string, RunEvidence['goals'][number]>();
  for (const node of nodes) {
    const row = rows.get(node.goalType) ?? { type: node.goalType, count: 0, blocked: 0 };
    row.count += 1;
    if (isBlocked(node)) row.blocked += 1;
    rows.set(node.goalType, row);
  }
  return [...rows.values()];
}

function verdictTallies(events: readonly FactoryEvent[]): Tally[] {
  const checks: Tally = { name: 'deterministic checks', passed: 0, failed: 0 };
  const judges = new Map<string, Tally>();
  for (const e of events) {
    if (e.type !== 'deterministic-checked' && e.type !== 'judge-verdict') continue;
    let tally = checks;
    if (e.type === 'judge-verdict') {
      tally = judges.get(e.judgeType) ?? { name: e.judgeType, passed: 0, failed: 0 };
      judges.set(e.judgeType, tally);
    }
    if (e.verdict.pass) tally.passed += 1;
    else tally.failed += 1;
  }
  return [checks, ...judges.values()].filter((t) => t.passed + t.failed > 0);
}

function blockedGoals(events: readonly FactoryEvent[], nodes: readonly GoalTreeNode[]): RunEvidence['blockers'] {
  const reasons = new Map<string, string>();
  for (const e of events) {
    if (e.type === 'emitted' && e.report.blockers[0] !== undefined) reasons.set(e.goalId, e.report.blockers[0]);
    else if (e.type === 'blocked') reasons.set(e.goalId, e.brief.question);
  }
  return nodes
    .filter((n) => isBlocked(n) && !n.children.some(isBlocked))
    .map((n) => ({ title: n.title, type: n.goalType, reason: reasons.get(n.goalId) ?? 'no reason recorded' }));
}
