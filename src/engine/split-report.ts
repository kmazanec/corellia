import type { ChildPlan } from '../contract/decision.js';
import type { Goal } from '../contract/goal.js';
import type { Artifact, BlockedModule, Report } from '../contract/report.js';
import { routeReportMemory, type MemoryRouting } from './report-memory.js';

export interface SplitPromotion {
  lessons: string[];
  learned: string;
}

export async function promoteChildReports(params: MemoryRouting & {
  childGoals: Goal[];
  childReports: Report[];
}): Promise<SplitPromotion> {
  const allLessons: string[] = [];
  for (const [index, report] of params.childReports.entries()) {
    allLessons.push(...(await routeReportMemory(params.childGoals[index]!, report, params)));
  }
  const learned = params.childReports.map((report) => report.learned).filter((line) => line.length > 0);
  return { lessons: [...new Set(allLessons)], learned: [...new Set(learned)].join('\n') };
}

export function buildSplitRoundReport(params: {
  mergedArtifact: Artifact | null;
  childGoals: Goal[];
  childReports: Report[];
  promotion: SplitPromotion;
  extraFindings: string[];
  integrationFindings: string[];
  integrationBlockers: string[];
  comprehendFindings: string[];
  comprehendBlockers: string[];
}): Report {
  const childBlockers = params.childReports.flatMap((report) => report.blockers);
  const partialDelivery = buildPartialDelivery(params.childGoals, params.childReports, childBlockers);
  const memoriesUsed = [...new Set(params.childReports.flatMap((report) => report.memoriesUsed))];
  const carriesMemory = params.promotion.lessons.length > 0 || memoriesUsed.length > 0;
  return {
    artifact: params.mergedArtifact,
    proof: [],
    lessons: params.promotion.lessons,
    memoriesUsed,
    ...(carriesMemory ? { memoryRouted: true as const } : {}),
    blockers: [
      ...params.integrationBlockers,
      ...params.comprehendBlockers,
      ...childBlockers,
    ],
    findings: [
      ...params.extraFindings,
      ...params.integrationFindings,
      ...params.comprehendFindings,
      ...params.childReports.flatMap((report) => report.findings),
    ],
    learned: params.promotion.learned,
    ...(partialDelivery !== undefined ? { partialDelivery } : {}),
  };
}

/**
 * Enumerate the child modules that blocked (issue A5), for the ship-what's-green
 * report. Records both the operator-facing {goalId, title, blocker} list and the
 * exact blocker strings those modules contributed, so the collect decision can
 * separate child-origin blockers from root-level acceptance/integration
 * failures. Returns undefined when no child blocked (nothing partial to surface).
 */
function buildPartialDelivery(
  childGoals: Goal[],
  childReports: Report[],
  childBlockers: string[],
): Report['partialDelivery'] {
  const blockedModules: BlockedModule[] = [];
  for (let index = 0; index < childReports.length; index++) {
    const report = childReports[index]!;
    if (report.blockers.length === 0) continue;
    const childGoal = childGoals[index];
    blockedModules.push({
      goalId: childGoal?.id ?? `child-${index}`,
      title: childGoal?.title ?? '(unknown module)',
      blocker: report.blockers[0] ?? 'unknown',
    });
  }
  if (blockedModules.length === 0) return undefined;
  return { blockedModules, childBlockers };
}

/**
 * The report of a child its parent can do without: why it stopped is worth
 * knowing, and is no failure of the work.
 */
export function optionalReport(report: Report): Report {
  return report.blockers.length === 0
    ? report
    : { ...report, blockers: [], findings: [...report.findings, ...report.blockers.map((why) => `Went on without: ${why}`)] };
}

export function childOutcomes(
  children: ChildPlan[],
  childReports: Report[],
): { plan: ChildPlan; report: Report }[] {
  return children.map((plan, index) => ({ plan, report: childReports[index]! }));
}
