import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { Registry } from '../contract/goal-type.js';
import type { PatternStore } from '../contract/pattern.js';
import type { Report } from '../contract/report.js';
import type { ToolImpl } from '../contract/tool.js';
import { settleSplits } from '../flywheel/settle-splits.js';
import {
  openLearnAssembly,
  openSandboxAssembly,
  type SandboxAssembly,
  type SandboxConfig,
} from './assembly.js';
import { refuseIgnoredScope } from './ignored-scope.js';
import { endedBeforeTree } from './revision/before-tree.js';
import { forgetDraft } from './revision/merge-draft.js';
import { applyRootEmissionGate } from './root-emission-gate.js';
import { finalizeSandboxedRun } from './sandbox-finalization.js';
import { treeSandboxFor } from './tree-sandbox.js';
import {
  DEFAULT_SPEND_CEILING_USD,
  createTreeState,
  type TreeState,
} from './tree-spend.js';

const SCRIPT_GRANTS = new Set(['test.run_scoped', 'test.run_impacted']);

export async function runRootGoal(params: {
  goal: Goal;
  sandbox: SandboxConfig | undefined;
  registry: Registry;
  store: EventStore;
  now: () => number;
  /** Where the splits this tree used are counted. */
  patterns?: PatternStore | undefined;
  /** Tools that act on the engine's own stores rather than on the worktree. */
  engineTools?: (treeState: TreeState) => ToolImpl[];
  setActiveAssembly: (assembly: SandboxAssembly | undefined) => void;
  /** See {@link TreeState.stopped}. */
  stopped?: (() => Error | null) | undefined;
  /** `goal` is the root as its worktree is, which can say more than what was commissioned. */
  runTree: (treeState: TreeState, goal: Goal) => Promise<Report>;
}): Promise<Report> {
  const startedAt = params.now();
  const treeState = createTreeState(
    params.goal.spendCeilingUsd ?? DEFAULT_SPEND_CEILING_USD,
    startedAt + params.goal.budget.wallClockMs,
  );
  if (params.stopped !== undefined) treeState.stopped = params.stopped;
  const report = await runInSandbox(params, treeState);
  await settleSplits({
    splits: treeState.splits,
    rootGoalId: params.goal.id,
    treeDelivered: report.blockers.length === 0,
    startedAt,
    patterns: params.patterns,
    store: params.store,
    now: params.now,
  });
  return report;
}

function runInSandbox(params: Parameters<typeof runRootGoal>[0], treeState: TreeState): Promise<Report> {
  if (params.sandbox === undefined) {
    return params.runTree(treeState, params.goal);
  }

  if (isLearnRootWithoutScripts(params.goal, params.registry)) {
    return runLearnRoot(params, treeState, params.sandbox);
  }

  return runSandboxedRoot(params, treeState, treeSandboxFor(params.sandbox, params.goal));
}

function isLearnRootWithoutScripts(goal: Goal, registry: Registry): boolean {
  return goal.parentId === null &&
    registry.has(goal.type) &&
    registry.get(goal.type).kind === 'learn' &&
    !registry.get(goal.type).grants.some((grant) => SCRIPT_GRANTS.has(grant));
}

async function runLearnRoot(
  params: Parameters<typeof runRootGoal>[0],
  treeState: TreeState,
  sandbox: SandboxConfig,
): Promise<Report> {
  const assembly = openLearnAssembly(
    sandbox,
    params.goal.id,
    params.registry,
    params.store,
  );
  params.setActiveAssembly(assembly);
  try {
    return await params.runTree(treeState, params.goal);
  } finally {
    params.setActiveAssembly(undefined);
  }
}

async function runSandboxedRoot(
  params: Parameters<typeof runRootGoal>[0],
  treeState: TreeState,
  sandbox: SandboxConfig,
): Promise<Report> {
  const early = (await endedBeforeTree({ ...params, sandbox })) ?? (await refuseIgnoredScope({ ...params, repoRoot: sandbox.repoRoot }));
  if (early !== null) return early;

  const { revision } = sandbox;
  // What a revision was given, with what came of merging the base branch.
  const goal = revision === undefined || params.goal.type !== 'revise-pr' ? params.goal : { ...params.goal, spec: revision.spec };
  const assembly = await openSandboxAssembly(
    sandbox,
    goal.id,
    params.registry,
    params.store,
    params.now,
    treeState.deadline,
    params.engineTools?.(treeState),
  );
  params.setActiveAssembly(assembly);
  treeState.stopped = () => params.stopped?.() ?? assembly.stopped?.() ?? null;
  let report: Report | undefined;
  try {
    report = await params.runTree(treeState, goal);
    report = await applyRootEmissionGate({
      goal,
      report,
      worktree: assembly.worktree,
      registry: params.registry,
      store: params.store,
      now: params.now,
    });
    return report;
  } finally {
    await finalizeSandboxedRun({
      goal,
      report,
      worktree: assembly.worktree,
      store: params.store,
      now: params.now,
      pushBranch: assembly.pushBranch,
    });
    if (revision?.merge?.is === 'drafted') forgetDraft(assembly.worktree, revision.merge);
    params.setActiveAssembly(undefined);
  }
}
