/**
 * One commission run with the coverage gate and without it, side by side: what
 * each run cost and how long it took, how much of the cost went on learning about
 * the repo, and how many of its criteria passed. A pure fold over the event log.
 */

import type { FactoryEvent } from '../contract/events.js';
import { costSummary } from './projections.js';
import { projectRunEvidence } from './run-evidence.js';

export interface KnowledgeRun {
  /** Null when no provider reported a price, which is not the same as free. */
  spentUsd: number | null;
  /** The part of it spent mapping the repo and reading its regions. */
  learningUsd: number;
  elapsedMs: number;
  /** The maps and dives that ran, by title. */
  learned: string[];
  /** What the gate asked for and the budget could not pay for. */
  skipped: string[];
  /** The criteria that passed when the last round was assessed; null when no round was. */
  criteria: { passing: number; total: number } | null;
  /** Why the run did not deliver; empty when it did. Null when it never ended. */
  blockers: string[] | null;
}

const LEARNS: ReadonlySet<string> = new Set(['map-repo', 'deep-dive-region']);

export function projectKnowledgeRun(events: readonly FactoryEvent[], rootGoalId: string): KnowledgeRun {
  const evidence = projectRunEvidence(events, rootGoalId);
  const inTree = events.filter((e) => isWithin(e.goalId, rootGoalId));
  const learning = inTree.flatMap((e) => (e.type === 'goal-received' && LEARNS.has(e.goal.type) ? [e.goal] : []));
  const spentLearning = inTree.filter((e) => learning.some((goal) => isWithin(e.goalId, goal.id)));
  const lastRound = evidence.rounds.at(-1);
  const reports = inTree.flatMap((e) => (e.type === 'emitted' && e.goalId === rootGoalId ? [e.report] : []));

  return {
    spentUsd: evidence.spentUsd,
    learningUsd: costSummary(spentLearning).tree.costUsd ?? 0,
    elapsedMs: evidence.elapsedMs,
    learned: learning.map((goal) => goal.title),
    skipped: [...new Set(inTree.flatMap((e) => (e.type === 'gate-checked' ? (e.skipped ?? []) : [])))],
    criteria: lastRound === undefined ? null : { passing: lastRound.passing, total: lastRound.total },
    blockers: reports.at(-1)?.blockers ?? null,
  };
}

/** The runs as a Markdown table, one row each, with what each learned listed below. */
export function renderKnowledgeComparison(runs: readonly { label: string; run: KnowledgeRun }[]): string {
  const rows = runs.map(({ label, run }) => [
    label,
    run.spentUsd === null ? 'not priced' : usd(run.spentUsd),
    usd(run.learningUsd),
    `${(run.elapsedMs / 60_000).toFixed(1)} min`,
    run.criteria === null ? 'none assessed' : `${run.criteria.passing} of ${run.criteria.total}`,
    outcome(run),
  ]);
  const notes = runs.flatMap(({ label, run }) => [
    ...(run.learned.length > 0 ? [`- ${label} learned: ${run.learned.join(', ')}`] : []),
    ...(run.skipped.length > 0 ? [`- ${label} had no budget to learn: ${run.skipped.join(', ')}`] : []),
    ...(run.blockers ?? []).map((blocker) => `- ${label} was blocked: ${blocker}`),
  ]);
  return [
    '| Run | Cost | Of it, learning | Time | Criteria passed | Outcome |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((cells) => `| ${cells.join(' | ')} |`),
    ...(notes.length > 0 ? ['', ...notes] : []),
  ].join('\n');
}

function isWithin(goalId: string, ancestorId: string): boolean {
  return goalId === ancestorId || goalId.startsWith(`${ancestorId}/`);
}

function outcome({ blockers }: KnowledgeRun): string {
  if (blockers === null) return 'did not end';
  return blockers.length === 0 ? 'delivered' : 'blocked';
}

function usd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}
