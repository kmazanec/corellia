import type { ChildPlan, Decision } from '../contract/decision.js';
import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { GoalTypeDef } from '../contract/goal-type.js';
import type { Report } from '../contract/report.js';
import type { FinishedSplit } from '../flywheel/settle-splits.js';
import { blockedReport } from './reports.js';

type SplitDecision = Extract<Decision, { kind: 'split' }>;

export async function runSplitDispatch(params: {
  goal: Goal;
  typeDef: GoalTypeDef;
  decision: SplitDecision;
  terracedLoserFindings: string[];
  /** The memo key of this split, or null when there is nothing to remember. */
  pattern: string | null;
  /** Where the tree collects its finished splits, to be counted when it ends. */
  splits: FinishedSplit[];
  store: EventStore;
  now: () => number;
  runMilestone: (children: ChildPlan[]) => Promise<Report>;
  runSplit: (children: ChildPlan[], terracedLoserFindings: string[]) => Promise<Report>;
}): Promise<Report> {
  const splitReport = await executeSplit({
    typeDef: params.typeDef,
    goal: params.goal,
    children: params.decision.children,
    terracedLoserFindings: params.terracedLoserFindings,
    store: params.store,
    now: params.now,
    runMilestone: params.runMilestone,
    runSplit: params.runSplit,
  });

  if (params.pattern !== null) {
    params.splits.push({
      goalId: params.goal.id,
      pattern: params.pattern,
      delivered: splitReport.blockers.length === 0,
    });
  }

  return splitReport;
}

async function executeSplit(params: {
  typeDef: GoalTypeDef;
  goal: Goal;
  children: ChildPlan[];
  terracedLoserFindings: string[];
  store: EventStore;
  now: () => number;
  runMilestone: (children: ChildPlan[]) => Promise<Report>;
  runSplit: (children: ChildPlan[], terracedLoserFindings: string[]) => Promise<Report>;
}): Promise<Report> {
  if (!params.typeDef.iterative) {
    return params.runSplit(params.children, params.terracedLoserFindings);
  }

  const effectiveMaxRounds = params.goal.maxRounds ?? params.typeDef.iterative.maxRounds;
  if (!Number.isInteger(effectiveMaxRounds) || effectiveMaxRounds < 1) {
    const report = blockedReport(
      `iterative maxRounds must be an integer >= 1 (effective value ${effectiveMaxRounds})`,
    );
    await params.store.append({
      type: 'emitted',
      at: params.now(),
      goalId: params.goal.id,
      report,
    });
    return report;
  }

  return params.runMilestone(params.children);
}
