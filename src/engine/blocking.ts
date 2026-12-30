import type { DecisionBrief } from '../contract/decision.js';
import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { Report } from '../contract/report.js';
import { onlyPurseIsEmpty } from './comprehension-purse.js';
import { blockedReport, ceilingBrief, exhaustedBrief } from './reports.js';
import type { TreeState } from './tree-spend.js';

type BriefResolution = 'deny' | 'park' | 'bounce' | 'answered';

interface BriefParams {
  goal: Goal;
  brief: DecisionBrief;
  store: EventStore;
  now: () => number;
  onBrief: ((brief: DecisionBrief) => Promise<BriefResolution>) | undefined;
  /** Memories the goal used, when the block is the goal's own failure rather than the tree's. */
  memoriesUsed?: string[];
}

/**
 * Put a question to whoever answers briefs, and record it. The goal that asked
 * always leads the links, because that is how an answer finds its way back and
 * a brief written by a model may name nothing.
 */
export async function raiseBrief(params: BriefParams): Promise<void> {
  const others = params.brief.links.filter((link) => link !== params.goal.id);
  const brief = { ...params.brief, links: [params.goal.id, ...others] };
  const resolution = params.onBrief ? await params.onBrief(brief) : brief.onTimeout;
  await params.store.append({
    type: 'blocked',
    at: params.now(),
    goalId: params.goal.id,
    brief,
    resolution,
  });
}

export async function runBlock(params: BriefParams): Promise<Report> {
  await raiseBrief(params);
  const report = blockedReport(params.brief.question, [], null, params.memoriesUsed);
  await params.store.append({
    type: 'emitted',
    at: params.now(),
    goalId: params.goal.id,
    report,
  });
  return report;
}

export async function ceilingReachedOnce(params: {
  goal: Goal;
  treeState: TreeState;
  store: EventStore;
  now: () => number;
}): Promise<void> {
  if (params.treeState.ceilingEmitted) {
    return;
  }

  params.treeState.ceilingEmitted = true;
  await params.store.append({
    type: 'ceiling-reached',
    at: params.now(),
    goalId: params.goal.id,
    spentUsd: params.treeState.spentUsd,
    ceilingUsd: params.treeState.ceilingUsd,
  });
}

/**
 * Stop a goal that has no money left to run on. A tree at its ceiling asks a
 * person whether the work is worth more. An empty comprehension purse asks
 * nobody: the tree goes on, without what this goal would have learned.
 */
export async function ceilingReport(params: {
  goal: Goal;
  treeState: TreeState;
  store: EventStore;
  now: () => number;
  onBrief: ((brief: DecisionBrief) => Promise<BriefResolution>) | undefined;
}): Promise<Report> {
  const { goal, store, now, onBrief } = params;
  if (onlyPurseIsEmpty(params.treeState)) {
    await store.append({ type: 'budget-exhausted', at: now(), goalId: goal.id, dimension: 'comprehension' });
    return runBlock({ goal, brief: exhaustedBrief(goal, 'comprehension'), store, now, onBrief });
  }

  const treeState = params.treeState.within ?? params.treeState;
  await ceilingReachedOnce({ goal, treeState, store, now });
  return runBlock({ goal, brief: ceilingBrief(goal, treeState.spentUsd, treeState.ceilingUsd), store, now, onBrief });
}
