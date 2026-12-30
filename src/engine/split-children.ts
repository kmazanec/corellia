import type { ChildPlan } from '../contract/decision.js';
import type { EventStore } from '../contract/events.js';
import type { Goal, Kind, MemoryPointer } from '../contract/goal.js';
import type { MemoryView } from '../contract/memory.js';
import type { Report } from '../contract/report.js';
import { subdivide } from './budget.js';
import type { ExternalWorld } from './external/world.js';
import { diveFactsAsMemories, type FactsForRegions } from './knowledge-memory.js';
import { classifyFatalDeps, injectStructuralFloor } from './dive-floor-handoff.js';
import type { RegionScanner } from './structural-floor.js';
import { blockedReport } from './reports.js';

/** Runs one child to its report. `comprehension` says it spends from the tree's comprehension purse. */
export type RunChild = (goal: Goal, comprehension?: boolean) => Promise<Report>;

export async function buildSplitChildGoals(params: {
  parent: Goal;
  children: ChildPlan[];
  memory: MemoryView;
}): Promise<Goal[]> {
  const budgets = subdivide(
    params.parent.budget,
    params.children.map((child) => child.budgetShare),
  );

  return Promise.all(params.children.map(async (child, index) => {
    // Pass the child's goal-type so retrieval can union in the type-layer
    // namespace for this operation alongside the project + global layers (ADR-049).
    const childMemories = await params.memory.query(child.title, child.scope, { goalType: child.type });
    const childBudget = budgets[index] ?? {
      attempts: 1,
      tokens: 1,
      toolCalls: 1,
      wallClockMs: 1,
    };

    return {
      id: `${params.parent.id}/${child.localId}`,
      type: child.type,
      parentId: params.parent.id,
      title: child.title,
      spec: child.spec,
      intent: child.intent ?? params.parent.intent,
      scope: child.scope,
      budget: childBudget,
      memories: childMemories,
      ...(params.parent.spendCeilingUsd !== undefined
        ? { spendCeilingUsd: params.parent.spendCeilingUsd }
        : {}),
    };
  }));
}

export async function appendChildSpawnedEvents(params: {
  parent: Goal;
  children: ChildPlan[];
  childGoals: Goal[];
  store: EventStore;
  now: () => number;
}): Promise<void> {
  for (let index = 0; index < params.children.length; index++) {
    const child = params.children[index]!;
    const childGoal = params.childGoals[index]!;
    await params.store.append({
      type: 'child-spawned',
      at: params.now(),
      goalId: params.parent.id,
      childId: childGoal.id,
      childType: child.type,
      dependsOn: child.dependsOn.map((localId) => `${params.parent.id}/${localId}`),
    });
  }
}

export async function runSplitChildren(params: {
  parent: Goal;
  children: ChildPlan[];
  childGoals: Goal[];
  store: EventStore;
  now: () => number;
  repoRoot: string;
  externalWorld?: ExternalWorld | undefined;
  factsForRegions: FactsForRegions | undefined;
  headSha: ((repoRoot: string) => Promise<string>) | undefined;
  regionScanner: RegionScanner | undefined;
  kindOf: (typeName: string) => Kind | undefined;
  runChild: RunChild;
}): Promise<Report[]> {
  const reportByLocalId = new Map<string, Promise<Report>>();
  const childByLocalId = new Map(params.children.map((child, index) => [
    child.localId,
    { child, goal: params.childGoals[index]! },
  ]));

  const startChild = (localId: string): Promise<Report> => {
    const existing = reportByLocalId.get(localId);
    if (existing !== undefined) return existing;

    const entry = childByLocalId.get(localId);
    if (entry === undefined) {
      throw new Error(`Dependency "${localId}" not found — this should have been caught in validateSplit`);
    }

    const depPlans = entry.child.dependsOn.map((depId) => childByLocalId.get(depId)?.child);
    const promise = runOneSplitChild({
      ...params,
      child: entry.child,
      childGoal: entry.goal,
      dependencyReports: () => Promise.all(entry.child.dependsOn.map(startChild)),
      dependencyPlans: depPlans,
    });
    reportByLocalId.set(localId, promise);
    return promise;
  };

  return Promise.all(params.children.map((child) => startChild(child.localId)));
}

async function runOneSplitChild(params: {
  parent: Goal;
  child: ChildPlan;
  childGoal: Goal;
  store: EventStore;
  now: () => number;
  repoRoot: string;
  externalWorld?: ExternalWorld | undefined;
  factsForRegions: FactsForRegions | undefined;
  headSha: ((repoRoot: string) => Promise<string>) | undefined;
  regionScanner: RegionScanner | undefined;
  kindOf: (typeName: string) => Kind | undefined;
  runChild: RunChild;
  dependencyReports: () => Promise<Report[]>;
  dependencyPlans: (ChildPlan | undefined)[];
}): Promise<Report> {
  try {
    const depReports = await params.dependencyReports();
    const fatal = classifyFatalDeps(depReports, params.dependencyPlans, params.kindOf);

    // A dependency that produced nothing AND is not a floorable comprehension
    // dive (a `make` dep whose behavior the dependent consumes) still hard-blocks
    // the dependent — proceeding blind on missing behavior is unsafe (ADR-037).
    if (fatal.hard.length > 0) {
      const report = blockedReport(
        `Blocked because a dependency failed without producing any usable artifact: ${fatal.hard[0]!.blocker}`,
      );
      await params.store.append({
        type: 'emitted',
        at: params.now(),
        goalId: params.childGoal.id,
        report,
      });
      return report;
    }

    const degradedFindings = await appendDependencyDegradedEvents({
      parent: params.parent,
      child: params.child,
      childGoal: params.childGoal,
      depReports,
      store: params.store,
      now: params.now,
    });

    // A build leaf whose primary-region dive produced nothing is not hard-blocked
    // (above): it proceeds on a mechanically-derived structural floor for those
    // regions instead of re-surveying the whole region from scratch and blocking
    // (issue dive-anchor-hallucination-blocks-region).
    const floor = await injectStructuralFloor({
      child: params.child,
      childGoal: params.childGoal,
      repoRoot: params.repoRoot,
      regionScanner: params.regionScanner,
      nullDiveRegions: fatal.floorableRegions,
      store: params.store,
      now: params.now,
    });

    const childGoalWithFacts = await injectDiveMemories({
      childGoal: floor.childGoal,
      repoRoot: params.repoRoot,
      factsForRegions: params.factsForRegions,
      headSha: params.headSha,
    });

    // Facts the child relies on are read now, after the lookups it waited for.
    const childGoalReady = (await params.externalWorld?.withFacts(childGoalWithFacts)) ?? childGoalWithFacts;

    const report = await params.runChild(childGoalReady, params.child.comprehension);
    const extraFindings = [...degradedFindings, ...floor.findings];
    return extraFindings.length > 0
      ? { ...report, findings: [...report.findings, ...extraFindings] }
      : report;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const report = blockedReport(`child threw: ${message}`);
    await params.store.append({
      type: 'emitted',
      at: params.now(),
      goalId: params.childGoal.id,
      report,
    });
    return report;
  }
}

async function appendDependencyDegradedEvents(params: {
  parent: Goal;
  child: ChildPlan;
  childGoal: Goal;
  depReports: Report[];
  store: EventStore;
  now: () => number;
}): Promise<string[]> {
  const degradedFindings: string[] = [];
  for (let index = 0; index < params.depReports.length; index++) {
    const report = params.depReports[index]!;
    if (report.blockers.length === 0 || report.artifact === null) continue;

    const depLocalId = params.child.dependsOn[index]!;
    const blocker = report.blockers[0] ?? 'unknown';
    await params.store.append({
      type: 'dependency-degraded',
      at: params.now(),
      goalId: params.childGoal.id,
      dependency: `${params.parent.id}/${depLocalId}`,
      blocker,
    });
    degradedFindings.push(
      `Proceeded on a degraded dependency (${depLocalId}) that blocked but produced a usable partial: ${blocker}`,
    );
  }
  return degradedFindings;
}

async function injectDiveMemories(params: {
  childGoal: Goal;
  repoRoot: string;
  factsForRegions: FactsForRegions | undefined;
  headSha: ((repoRoot: string) => Promise<string>) | undefined;
}): Promise<Goal> {
  const memories = await lateDiveMemories(params);
  return memories.length > 0
    ? { ...params.childGoal, memories: [...params.childGoal.memories, ...memories] }
    : params.childGoal;
}

async function lateDiveMemories(params: {
  childGoal: Goal;
  repoRoot: string;
  factsForRegions: FactsForRegions | undefined;
  headSha: ((repoRoot: string) => Promise<string>) | undefined;
}): Promise<MemoryPointer[]> {
  let headSha = '';
  if (params.headSha !== undefined && params.repoRoot.length > 0) {
    try {
      headSha = await params.headSha(params.repoRoot);
    } catch {
      headSha = '';
    }
  }

  return diveFactsAsMemories({
    factsForRegions: params.factsForRegions,
    repoRoot: params.repoRoot,
    scope: params.childGoal.scope,
    headSha,
  });
}
