import type { Brain } from '../contract/brain.js';
import type { ChildPlan, Decision, DecisionBrief } from '../contract/decision.js';
import type { EventStore } from '../contract/events.js';
import type { Goal, Kind, Usage } from '../contract/goal.js';
import type { CheckContext, Registry } from '../contract/goal-type.js';
import type { MemoryView } from '../contract/memory.js';
import type { PatternStore } from '../contract/pattern.js';
import type { Artifact, Report } from '../contract/report.js';
import type { SensitivityFact } from '../contract/risk.js';
import type { ToolBroker } from '../contract/tool.js';
import { createAttemptRunner } from './attempt/loop.js';
import { noteClosedGates, type GateAuthority } from './authority-gate.js';
import {
  ceilingReachedOnce,
  ceilingReport,
  raiseBrief,
  runBlock,
} from './blocking.js';
import {
  createCheckpointShaMemo,
  type CheckpointShaMemo,
  type CheckpointVerifyGateway,
} from './checkpoint-verify.js';
import { affordableComprehension } from './comprehension-purse.js';
import {
  resolveDecisionPhase,
  type DecisionPhaseResult,
} from './decision/phase.js';
import { enterGoal } from './goal-entry.js';
import type { ExternalWorld } from './external/world.js';
import type { RoundChecks } from './milestone/round-assessment.js';
import type { EngineKnowledge } from './options.js';
import { memoryRoutingFor, routeReportMemory } from './report-memory.js';
import { blockedReport } from './reports.js';
import { runSplitDispatch } from './split-dispatch.js';
import { createSplitRunner } from './split-runner.js';
import { fsRegionScanner } from './region-scanner.js';
import { emptyTargetShape, isEmptyTarget } from './decision/scaffold-first.js';
import {
  debitTreeState,
  hasReachedSpendCeiling,
  type TreeState,
} from './tree-spend.js';
import type { TreeWorktree } from './worktree.js';

type BriefResolution = 'deny' | 'park' | 'bounce' | 'answered';
type RecursiveRunnerDeps = Parameters<typeof createRecursiveRunner>[0] & {
  /** The tree's HEAD-SHA memo for verify-on-read, injected by createRecursiveRunner. */
  checkpointShaMemo: CheckpointShaMemo;
};
type GoalEntry = Awaited<ReturnType<typeof enterGoal>>;
type ReadyGoalEntry = Extract<GoalEntry, { kind: 'ready' }>;
type ReadyDecision = Extract<DecisionPhaseResult, { kind: 'ready' }> & {
  entry: ReadyGoalEntry;
};
type ReadySatisfyDecision = ReadyDecision & {
  decision: Extract<Decision, { kind: 'satisfy' }>;
};
type ReadySplitDecision = ReadyDecision & {
  decision: Extract<Decision, { kind: 'split' }>;
};

export interface RecursiveRunner {
  run: (goal: Goal, treeState: TreeState) => Promise<Report>;
}

export function createRecursiveRunner(deps: {
  registry: Registry;
  brain: Brain;
  store: EventStore;
  /** The shared type/global memory store (ADR-049); undefined ⇒ single-store behavior. */
  sharedStore: EventStore | undefined;
  memory: MemoryView;
  now: () => number;
  goldenCapture: boolean;
  enforceToolCallBudget: boolean;
  sensitivity: readonly SensitivityFact[];
  onGate: GateAuthority | undefined;
  onBrief: () => ((brief: DecisionBrief) => Promise<BriefResolution>) | undefined;
  patterns: PatternStore | undefined;
  knowledge: EngineKnowledge | undefined;
  effectiveBroker: () => ToolBroker | undefined;
  activeWorktree: () => TreeWorktree | undefined;
  externalWorld: () => ExternalWorld | undefined;
  checkContextFor: (goalId: string) => CheckContext | undefined;
  /** How a round's acceptance criteria are run; omit to run them in the sandbox. */
  roundChecks?: RoundChecks;
  persistLeafKnowledge: (goal: Goal, artifact: Artifact) => Promise<void>;
  runChild: (goal: Goal, treeState: TreeState) => Promise<Report>;
  decideSkillBlock: (goalType: string) => string | undefined;
  repoShapeHint: (goal: Goal) => string | undefined;
}): RecursiveRunner {
  // One HEAD-SHA memo shared across every checkpoint (decide / split / integrate)
  // of every goal. Keyed by repoRoot — and each tree gets a unique worktree root
  // — so an unchanged repo re-verifies at most once per HEAD move, and a new tree
  // starts with a cold memo automatically.
  const runnerDeps: RecursiveRunnerDeps = { ...deps, checkpointShaMemo: createCheckpointShaMemo() };
  return {
    run: (goal, treeState) => runRecursiveGoal(runnerDeps, goal, treeState),
  };
}

async function runRecursiveGoal(
  deps: RecursiveRunnerDeps,
  goal: Goal,
  treeState: TreeState,
): Promise<Report> {
  const stopped = treeState.stopped?.();
  if (stopped) return blockedReport(stopped.message);

  const entry = await enterRecursiveGoal(deps, goal, treeState);
  if (entry.kind === 'ceiling') {
    return runCeilingReport(deps, goal, treeState);
  }
  if (entry.kind === 'emitted') {
    return entry.report;
  }

  const decision = await decideGoal(deps, goal, treeState, entry);
  if (decision.kind === 'ceiling') {
    return runCeilingReport(deps, goal, treeState);
  }
  if (decision.kind === 'emitted') {
    return decision.report;
  }

  await appendDecidedEvent(deps, goal, decision);
  return dispatchDecision(deps, goal, treeState, decision);
}

function enterRecursiveGoal(
  deps: RecursiveRunnerDeps,
  goal: Goal,
  treeState: TreeState,
): Promise<GoalEntry> {
  return enterGoal({
    goal,
    registry: deps.registry,
    store: deps.store,
    now: deps.now,
    sensitivity: deps.sensitivity,
    onGate: deps.onGate,
    onBrief: noteClosedGates(deps.onBrief(), treeState, 'entry'),
    hasReachedCeiling: () => hasReachedSpendCeiling(treeState),
  });
}

async function appendDecidedEvent(
  deps: RecursiveRunnerDeps,
  goal: Goal,
  decision: ReadyDecision,
): Promise<void> {
  await deps.store.append({
    type: 'decided',
    at: deps.now(),
    goalId: goal.id,
    decision: decision.decision,
    ...(decision.decideUsage !== undefined ? { usage: decision.decideUsage } : {}),
  });
}

function dispatchDecision(
  deps: RecursiveRunnerDeps,
  goal: Goal,
  treeState: TreeState,
  decision: ReadyDecision,
): Promise<Report> {
  switch (decision.decision.kind) {
    case 'satisfy':
      return runSatisfyDecision(deps, goal, treeState, {
        ...decision,
        decision: decision.decision,
      });

    case 'split':
      return runSplitDecision(deps, goal, treeState, {
        ...decision,
        decision: decision.decision,
      });

    case 'block':
      return runBlockFor(deps, goal, decision.decision.brief);

    default:
      return assertNever(decision.decision);
  }
}

async function runSatisfyDecision(
  deps: RecursiveRunnerDeps,
  goal: Goal,
  treeState: TreeState,
  decision: ReadySatisfyDecision,
): Promise<Report> {
  const report = await createAttemptRunner({
    registry: deps.registry,
    brain: deps.brain,
    store: deps.store,
    now: deps.now,
    effectiveBroker: deps.effectiveBroker,
    sandboxRepoRoot: () => deps.activeWorktree()?.repoRoot,
    checkContextFor: deps.checkContextFor,
    sensitivity: deps.sensitivity,
    onGate: deps.onGate,
    onBrief: () => noteClosedGates(deps.onBrief(), treeState, 'emission'),
    enforceToolCallBudget: deps.enforceToolCallBudget,
    goldenCapture: deps.goldenCapture,
    persistLeafKnowledge: deps.persistLeafKnowledge,
    runBlock: (blockGoal, brief, memoriesUsed) => runBlockFor(deps, blockGoal, brief, memoriesUsed),
    ceilingReport: (ceilingGoal, ceilingTreeState) =>
      runCeilingReport(deps, ceilingGoal, ceilingTreeState),
  }).runAttemptLoop({
    goal,
    initialTier: decision.entry.tier,
    initialTierIndex: decision.entry.tierIndex,
    tierLadder: decision.entry.tierLadder,
    entryRisk: decision.entry.entryRisk,
    treeState,
  });
  // A leaf's memory streams are routed at its parent's integrate edge. A root has
  // no parent, so what it used and learned is routed here.
  if (goal.parentId === null) {
    await routeReportMemory(goal, report, memoryRoutingFor(deps, treeState, deps.activeWorktree()?.repoRoot));
  }
  return report;
}

function runSplitDecision(
  deps: RecursiveRunnerDeps,
  goal: Goal,
  treeState: TreeState,
  decision: ReadySplitDecision,
): Promise<Report> {
  const splitRunner = createSplitRunnerFor(deps, treeState, decision.entry.typeDef.kind);
  return runSplitDispatch({
    goal,
    typeDef: decision.entry.typeDef,
    decision: decision.decision,
    terracedLoserFindings: decision.terracedLoserFindings,
    pattern: decision.pattern,
    splits: treeState.splits,
    store: deps.store,
    now: deps.now,
    runMilestone: (children) => splitRunner.runMilestone(goal, children, treeState),
    runSplit: (children, findings) =>
      splitRunner.runSplit(goal, children, findings, treeState),
  });
}

function createSplitRunnerFor(deps: RecursiveRunnerDeps, tree: TreeState, kind: Kind) {
  return createSplitRunner({
    memory: deps.memory,
    registry: deps.registry,
    brain: deps.brain,
    goldenCapture: deps.goldenCapture,
    store: deps.store,
    ...(deps.sharedStore !== undefined ? { sharedStore: deps.sharedStore } : {}),
    now: deps.now,
    activeWorktree: deps.activeWorktree,
    externalWorld: deps.externalWorld,
    factsForRegions: deps.knowledge?.factsForRegions,
    headSha: deps.knowledge?.headSha,
    // A goal that learns relies on no artifact, so it has none to keep fresh.
    checkpointKnowledge: kind === 'learn' ? undefined : checkpointGatewayFrom(knowledgeWithinMeans(deps, tree)),
    checkpointShaMemo: deps.checkpointShaMemo,
    regionScanner: fsRegionScanner(),
    checkContextFor: deps.checkContextFor,
    roundChecks: deps.roundChecks,
    persistLeafKnowledge: deps.persistLeafKnowledge,
    runChild: deps.runChild,
    decideSkillBlock: deps.decideSkillBlock,
    raiseBrief: (goal, brief) =>
      raiseBrief({ goal, brief, store: deps.store, now: deps.now, onBrief: deps.onBrief() }),
    ceilingReachedOnce: (goal, treeState) =>
      ceilingReachedOnce({
        goal,
        treeState,
        store: deps.store,
        now: deps.now,
      }),
    ceilingReport: (goal, treeState) => runCeilingReport(deps, goal, treeState),
  });
}

async function decideGoal(
  deps: RecursiveRunnerDeps,
  goal: Goal,
  treeState: TreeState,
  entry: Extract<Awaited<ReturnType<typeof enterGoal>>, { kind: 'ready' }>,
) {
  const brainConfig = (deps.brain as { config?: { modelByTier?: Record<string, string> } }).config;
  const emptyTarget = isEmptyTarget(goal, deps.activeWorktree());
  const knowledge = knowledgeWithinMeans(deps, treeState);
  const decision = await resolveDecisionPhase({
    goal,
    typeDef: entry.typeDef,
    tier: entry.tier,
    registry: deps.registry,
    brain: deps.brain,
    store: deps.store,
    now: deps.now,
    patterns: deps.patterns,
    goldenCapture: deps.goldenCapture,
    ...(brainConfig !== undefined ? { brainConfig } : {}),
    skillForGoalType: deps.decideSkillBlock,
    repoShapeForGoal: emptyTarget ? emptyTargetShape : deps.repoShapeHint,
    emptyTarget,
    ...(deps.activeWorktree()?.repoRoot !== undefined
      ? { repoRoot: deps.activeWorktree()!.repoRoot }
      : {}),
    // An empty repo has nothing to comprehend, so the coverage gate has nothing to ask for.
    ...(knowledge !== undefined && !emptyTarget ? { knowledge } : {}),
    checkpointKnowledge: checkpointGatewayFrom(knowledge),
    checkpointShaMemo: deps.checkpointShaMemo,
    debitUsage: (usage: Usage) => debitTreeState(treeState, usage),
    hasReachedCeiling: () => hasReachedSpendCeiling(treeState),
  });
  return decision.kind === 'ready'
    ? { ...decision, entry }
    : decision;
}

type AffordableKnowledge = EngineKnowledge & { affordable: (plans: ChildPlan[]) => ChildPlan[] };

/** The knowledge wiring, starting only what the tree has the money and time to learn. */
function knowledgeWithinMeans(deps: RecursiveRunnerDeps, tree: TreeState): AffordableKnowledge | undefined {
  return deps.knowledge === undefined
    ? undefined
    : { ...deps.knowledge, affordable: (plans) => affordableComprehension(tree, plans, deps.now()) };
}

/**
 * The checkpoint verify-on-read gateway is the freshness slice of the full
 * knowledge wiring: re-read facts (`query`/`headSha`) and, on drift, self-validate
 * (`validate`) or mint a refresh (`mintComprehension`). Undefined knowledge ⇒ no
 * checkpoint, so the decide and integrate edges run exactly as before.
 */
function checkpointGatewayFrom(
  knowledge: AffordableKnowledge | undefined,
): CheckpointVerifyGateway | undefined {
  return knowledge === undefined
    ? undefined
    : {
        query: knowledge.query,
        headSha: knowledge.headSha,
        validate: knowledge.validate,
        mintComprehension: knowledge.mintComprehension,
        affordable: knowledge.affordable,
      };
}

function assertNever(value: never): never {
  throw new Error(`Unhandled decision: ${JSON.stringify(value)}`);
}

function runBlockFor(
  deps: RecursiveRunnerDeps,
  goal: Goal,
  brief: DecisionBrief,
  memoriesUsed: string[] = [],
): Promise<Report> {
  return runBlock({
    goal,
    brief,
    store: deps.store,
    now: deps.now,
    onBrief: deps.onBrief(),
    memoriesUsed,
  });
}

function runCeilingReport(
  deps: RecursiveRunnerDeps,
  goal: Goal,
  treeState: TreeState,
): Promise<Report> {
  return ceilingReport({
    goal,
    treeState,
    store: deps.store,
    now: deps.now,
    onBrief: deps.onBrief(),
  });
}
