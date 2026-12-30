import type { ChildPlan } from '../../contract/decision.js';
import type { EventStore } from '../../contract/events.js';
import type { Goal } from '../../contract/goal.js';
import type { GoalTypeDef, Registry } from '../../contract/goal-type.js';
import type { KnowledgeArtifact } from '../../contract/knowledge.js';
import {
  coverageCheck,
  requiredCategories,
  type CoverageGoal,
  type KnowledgeForCoverage,
  type MissingRequirement,
} from '../../library/coverage.js';
import { checkpointVerifyArtifacts } from '../coverage-checkpoint.js';
import {
  encodeMissing,
  encodeRefresh,
  filterMissingCoveredByRefresh,
  injectCoverageChildren,
} from '../coverage-gate.js';

export interface KnowledgeCoverageGateway {
  query: (repoRoot: string) => Promise<KnowledgeForCoverage>;
  validate: (artifact: KnowledgeArtifact) => Promise<boolean>;
  mintComprehension: (missing: MissingRequirement[]) => ChildPlan[];
  regionExists?: (repoRoot: string, region: string) => boolean;
  /** Those of the given plans the tree has the money and time for. Absent, it has them for all. */
  affordable?: (plans: ChildPlan[]) => ChildPlan[];
}

/** Work that would meet an unmet requirement, and how the gate event names that requirement. */
interface Wanted {
  label: string;
  plan: ChildPlan;
}

export async function runKnowledgeCoverageSplitGate(params: {
  goal: Goal;
  kind: GoalTypeDef['kind'];
  children: ChildPlan[];
  repoRoot: string;
  knowledge: KnowledgeCoverageGateway;
  registry: Registry;
  store: EventStore;
  now: () => number;
}): Promise<ChildPlan[]> {
  const coverageGoal = buildCoverageGoal({
    goal: params.goal,
    kind: params.kind,
    children: params.children,
    repoRoot: params.repoRoot,
    registry: params.registry,
    ...(params.knowledge.regionExists !== undefined
      ? { regionExists: params.knowledge.regionExists }
      : {}),
  });

  const unmet = await unmetRequirements(params, coverageGoal);
  const wanted = distinct(unmet, params.children);
  const plans = wanted.map(({ plan }) => plan);
  const comprehension = params.knowledge.affordable?.(plans) ?? plans;
  const skipped = wanted.filter(({ plan }) => !comprehension.includes(plan)).map(({ label }) => label);

  await params.store.append({
    type: 'gate-checked',
    at: params.now(),
    goalId: params.goal.id,
    ok: unmet.length === 0,
    missing: unmet.map(({ label }) => label),
    ...(skipped.length > 0 ? { skipped } : {}),
  });

  return injectCoverageChildren({
    children: params.children,
    comprehension,
    resolveType: (type) =>
      params.registry.has(type) ? params.registry.get(type) : undefined,
  });
}

/**
 * What the policy asks for that the repo's knowledge does not have, then what it
 * has that no longer holds. Only the categories this goal needs are checked for
 * the latter: a map nobody here reads can stay out of date until somebody does.
 */
async function unmetRequirements(
  params: Parameters<typeof runKnowledgeCoverageSplitGate>[0],
  coverageGoal: CoverageGoal,
): Promise<{ label: string; plans: ChildPlan[] }[]> {
  const { knowledge } = params;
  const state = await knowledge.query(params.repoRoot);
  const required = requiredCategories(coverageGoal);
  const { refreshChildren, validatedOk, refreshedCategories } = await checkpointVerifyArtifacts({
    goal: params.goal,
    knowledge: { ...state, artifacts: state.artifacts.filter(({ category }) => required.includes(category)) },
    repoRoot: params.repoRoot,
    knowledgeGateway: knowledge,
    store: params.store,
    now: params.now,
  });

  const { missing } = coverageCheck(coverageGoal, state, validatedOk);
  return [
    ...filterMissingCoveredByRefresh(missing, refreshedCategories).map((miss) => ({
      label: encodeMissing(miss),
      plans: knowledge.mintComprehension([miss]),
    })),
    ...refreshChildren.map((plan) => ({ label: encodeRefresh(plan), plans: [plan] })),
  ];
}

/**
 * Each piece of work once, under an id nothing else in the split has. A region is
 * asked for twice when the goal's scope and a child's both name it, and two
 * regions can come to one id.
 */
function distinct(unmet: { label: string; plans: ChildPlan[] }[], children: readonly ChildPlan[]): Wanted[] {
  const wanted = unmet.flatMap(({ label, plans }) => plans.map((plan): Wanted => ({ label, plan })));
  const once = new Map(wanted.map((want) => [JSON.stringify(want.plan), want]));
  const taken = new Set(children.map(({ localId }) => localId));
  return [...once.values()].map(({ label, plan }) => {
    let localId = plan.localId;
    for (let n = 2; taken.has(localId); n++) localId = `${plan.localId}-${n}`;
    taken.add(localId);
    return { label, plan: { ...plan, localId } };
  });
}

export function buildCoverageGoal(params: {
  goal: Goal;
  kind: GoalTypeDef['kind'];
  children: ChildPlan[];
  repoRoot: string;
  registry: Registry;
  regionExists?: (repoRoot: string, region: string) => boolean;
}): CoverageGoal {
  const childScopeEntries = makeLeafChildScopes(params.children, params.registry);
  const effectiveScope =
    childScopeEntries.length > 0
      ? [...params.goal.scope, ...childScopeEntries]
      : params.goal.scope;

  const regionExists = params.regionExists ?? (() => true);
  const existsByRegion = Object.fromEntries(
    effectiveScope.map((scopeEntry) => {
      const region = scopeEntry.replace(/\/$/, '');
      return [region, regionExists(params.repoRoot, region)];
    }),
  );

  return {
    kind: params.kind,
    isRootSplit: childScopeEntries.length === 0 && !params.registry.get(params.goal.type).leafOnly,
    scope: effectiveScope,
    typeName: params.goal.type,
    existsByRegion,
  };
}

function makeLeafChildScopes(children: ChildPlan[], registry: Registry): string[] {
  return children.flatMap((child) => {
    if (!registry.has(child.type)) return [];
    const childDef = registry.get(child.type);
    return childDef.kind === 'make' && childDef.leafOnly ? child.scope : [];
  });
}
