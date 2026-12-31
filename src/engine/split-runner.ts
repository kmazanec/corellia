import type { Brain } from '../contract/brain.js';
import type { ChildPlan, DecisionBrief } from '../contract/decision.js';
import type { EventStore } from '../contract/events.js';
import type { Goal, Usage } from '../contract/goal.js';
import type { CheckContext, Registry } from '../contract/goal-type.js';
import type { MemoryView } from '../contract/memory.js';
import type { Artifact, Report } from '../contract/report.js';
import { criteriaHeldTo } from '../library/carried-criteria.js';
import type {
  CheckpointShaMemo,
  CheckpointVerifyGateway,
} from './checkpoint-verify.js';
import type { ExternalWorld } from './external/world.js';
import type { FactsForRegions } from './knowledge-memory.js';
import type { RegionScanner } from './structural-floor.js';
import {
  runMilestoneLoop,
  type MilestoneRoundResult,
} from './milestone/loop.js';
import {
  assessMilestoneRound,
  type RoundChecks,
  type RoundAssessment,
} from './milestone/round-assessment.js';
import { reDecideMilestoneRound } from './milestone/redecide-round.js';
import { runSplitRound } from './split-round.js';
import { createContradictionJudge } from '../memory/contradiction-judge.js';
import { comprehensionPurse } from './comprehension-purse.js';
import { debitTreeState, type TreeState } from './tree-spend.js';
import { commitRound, outOfScopeChanges, type TreeWorktree } from './worktree.js';

export interface SplitRunner {
  runSplit: (
    goal: Goal,
    children: ChildPlan[],
    extraFindings: string[],
    treeState: TreeState,
  ) => Promise<Report>;
  runMilestone: (
    goal: Goal,
    children: ChildPlan[],
    treeState: TreeState,
  ) => Promise<Report>;
}

export function createSplitRunner(deps: {
  memory: MemoryView;
  registry: Registry;
  brain: Brain;
  goldenCapture: boolean;
  store: EventStore;
  /** The shared type/global memory store (ADR-049), threaded to the promote edge. */
  sharedStore?: EventStore;
  now: () => number;
  activeWorktree: () => TreeWorktree | undefined;
  externalWorld: () => ExternalWorld | undefined;
  factsForRegions: FactsForRegions | undefined;
  headSha: ((repoRoot: string) => Promise<string>) | undefined;
  /**
   * The full knowledge gateway the integrate checkpoint re-reads facts through
   * (verify-on-read). Undefined ⇒ no knowledge wiring, so the checkpoint is a
   * no-op and the integrate judge runs exactly as before.
   */
  checkpointKnowledge: CheckpointVerifyGateway | undefined;
  /** The tree's HEAD-SHA memo, shared across decide / split / integrate checkpoints. */
  checkpointShaMemo: CheckpointShaMemo;
  regionScanner: RegionScanner | undefined;
  checkContextFor: (goalId: string) => CheckContext | undefined;
  /** How a round's acceptance criteria are run; omit to run them in the sandbox. */
  roundChecks?: RoundChecks | undefined;
  persistLeafKnowledge: (goal: Goal, artifact: Artifact) => Promise<void>;
  runChild: (goal: Goal, treeState: TreeState) => Promise<Report>;
  decideSkillBlock: (goalType: string) => string | undefined;
  raiseBrief: (goal: Goal, brief: DecisionBrief) => Promise<void>;
  ceilingReachedOnce: (goal: Goal, treeState: TreeState) => Promise<void>;
  ceilingReport: (goal: Goal, treeState: TreeState) => Promise<Report>;
}): SplitRunner {
  const runRound = (
    goal: Goal,
    children: ChildPlan[],
    extraFindings: string[],
    treeState: TreeState,
  ): Promise<MilestoneRoundResult> =>
    runSplitRound({
      goal,
      children,
      extraFindings,
      memory: deps.memory,
      registry: deps.registry,
      brain: deps.brain,
      goldenCapture: deps.goldenCapture,
      store: deps.store,
      ...(deps.sharedStore !== undefined ? { sharedStore: deps.sharedStore } : {}),
      contradictionJudge: createContradictionJudge({
        ...deps,
        debitUsage: (usage) => debitTreeState(treeState, usage),
      }),
      now: deps.now,
      activeRepoRoot: deps.activeWorktree()?.repoRoot,
      worktree: deps.activeWorktree(),
      externalWorld: deps.externalWorld(),
      factsForRegions: deps.factsForRegions,
      headSha: deps.headSha,
      checkpointKnowledge: deps.checkpointKnowledge,
      checkpointShaMemo: deps.checkpointShaMemo,
      regionScanner: deps.regionScanner,
      checkContext: deps.checkContextFor(goal.id),
      persist: deps.persistLeafKnowledge,
      runChild: (childGoal, comprehension) =>
        deps.runChild(childGoal, comprehension ? comprehensionPurse(treeState) : treeState),
    });

  const reDecideRound = (
    goal: Goal,
    treeState: TreeState,
    priorAssessment: RoundAssessment,
    priorRoundRef: string | null,
  ) =>
    reDecideMilestoneRound({
      goal,
      priorAssessment,
      priorRoundRef,
      worktreeRoot: deps.activeWorktree()?.root,
      registry: deps.registry,
      brain: deps.brain,
      store: deps.store,
      now: deps.now,
      decideSkill: deps.decideSkillBlock(goal.type),
      tier: deps.registry.get(goal.type).tier.default,
      debitUsage: (usage: Usage) => debitTreeState(treeState, usage),
    });

  const assessRound = (
    goal: Goal,
    criteriaArtifact: Artifact | null,
    mergedArtifact: Artifact | null,
    movedAnchors: Map<string, string>,
    treeState: TreeState,
  ) => {
    const worktree = deps.activeWorktree();
    const brainConfig = (deps.brain as { config?: { modelByTier?: Record<string, string> } }).config;
    return assessMilestoneRound({
      goal,
      criteriaArtifact,
      mergedArtifact,
      registry: deps.registry,
      brain: deps.brain,
      store: deps.store,
      now: deps.now,
      checkContext: deps.checkContextFor(goal.id),
      roundChecks: deps.roundChecks,
      goldenCapture: deps.goldenCapture,
      ...(worktree !== undefined ? { amendable: { worktree, moved: movedAnchors } } : {}),
      ...(brainConfig !== undefined ? { brainConfig } : {}),
      debitUsage: (usage: Usage) => debitTreeState(treeState, usage),
    });
  };

  return {
    async runSplit(goal, children, extraFindings, treeState) {
      const { report } = await runRound(goal, children, extraFindings, treeState);
      await deps.store.append({ type: 'emitted', at: deps.now(), goalId: goal.id, report });
      return report;
    },

    async runMilestone(goal, children, treeState) {
      const iterative = deps.registry.get(goal.type).iterative!; // dispatch guard guarantees presence
      const effectiveMaxRounds = goal.maxRounds ?? iterative.maxRounds;
      const movedAnchors = new Map<string, string>();
      return runMilestoneLoop({
        goal,
        initialChildren: children,
        effectiveMaxRounds,
        treeState,
        store: deps.store,
        now: deps.now,
        runRound: (roundChildren) => runRound(goal, roundChildren, [], treeState),
        reDecideRound: (priorAssessment, priorRoundRef) =>
          reDecideRound(goal, treeState, priorAssessment, priorRoundRef),
        persistCriteria: async (artifact) => {
          await recordOverruled(deps, goal, artifact);
          await deps.persistLeafKnowledge(goal, artifact);
        },
        commitRound: (roundIndex) => commitScopedRound(deps, goal, roundIndex),
        assessRound: (criteriaArtifact, mergedArtifact) =>
          assessRound(goal, criteriaArtifact, mergedArtifact, movedAnchors, treeState),
        raiseBrief: (brief) => deps.raiseBrief(goal, brief),
        ceilingReachedOnce: () => deps.ceilingReachedOnce(goal, treeState),
        ceilingReport: () => deps.ceilingReport(goal, treeState),
      });
    },
  };
}

/** Say which of the first delivery's criteria a revision's checklist dropped, and for whose comment. */
async function recordOverruled(deps: { store: EventStore; now(): number }, goal: Goal, checklist: Artifact): Promise<void> {
  for (const { criterion, item } of criteriaHeldTo(goal, checklist).overruled) {
    const { id: criterionId, claim } = criterion;
    await deps.store.append({ type: 'criterion-overruled', at: deps.now(), goalId: goal.id, criterionId, claim, item });
  }
}

/**
 * Commit a milestone round's in-scope work and surface any out-of-scope residue
 * it had to leave uncommitted as a `scope-escaped` event, so a stray path is
 * named in the log instead of silently riding to the emission gate.
 */
async function commitScopedRound(
  deps: { activeWorktree(): TreeWorktree | undefined; store: EventStore; now(): number },
  goal: Goal,
  roundIndex: number,
): Promise<string | null> {
  const worktree = deps.activeWorktree();
  if (worktree === undefined) return null;
  const sha = commitRound(worktree, roundIndex, goal.title, goal.scope);
  const residue = outOfScopeChanges(worktree.root, goal.scope);
  if (residue.length > 0) {
    await deps.store.append({
      type: 'scope-escaped',
      at: deps.now(),
      goalId: goal.id,
      source: 'round-commit',
      scope: goal.scope,
      paths: residue,
    });
  }
  return sha;
}
