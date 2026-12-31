import type { Brain, BrainContext } from '../../contract/brain.js';
import type { Decision } from '../../contract/decision.js';
import type { EventStore } from '../../contract/events.js';
import type { Goal, Tier, Usage } from '../../contract/goal.js';
import type { GoalTypeDef, Registry } from '../../contract/goal-type.js';
import type { PatternStore, SplitPattern } from '../../contract/pattern.js';
import type { Report } from '../../contract/report.js';
import { patternKey } from '../../flywheel/pattern-key.js';
import { specShape } from '../../flywheel/shape.js';
import { isKnowledgeRefresh, refreshChildren } from '../../library/knowledge-refresh.js';
import type {
  CheckpointShaMemo,
  CheckpointVerifyGateway,
} from '../checkpoint-verify.js';
import { verifyKnowledgeAtCheckpoint } from '../checkpoint-verify.js';
import type { KnowledgeCoverageGateway } from '../coverage/split-gate.js';
import {
  buildDecisionContext,
  memoStatus as deriveMemoStatus,
  shouldRunTerracedScan,
} from './context.js';
import { runMustDecomposeGuard } from './must-decompose-guard.js';
import { consultPatterns, signedSplitCorrection } from './pattern-offer.js';
import { acceptSplitDecision } from './split-acceptance.js';
import { runTerracedScan } from './terraced-scan.js';

export type DecisionPhaseResult =
  | {
      kind: 'ready';
      decision: Decision;
      decideUsage: Usage | undefined;
      terracedLoserFindings: string[];
      /** The memo key of the split that was decided, or null when there is no split to remember. */
      pattern: string | null;
    }
  | { kind: 'emitted'; report: Report }
  | { kind: 'ceiling' };

export async function resolveDecisionPhase(params: {
  goal: Goal;
  typeDef: GoalTypeDef;
  tier: Tier;
  registry: Registry;
  brain: Brain;
  store: EventStore;
  now: () => number;
  patterns: PatternStore | undefined;
  goldenCapture: boolean;
  brainConfig?: { modelByTier?: Record<string, string> };
  skillForGoalType: (goalType: string) => string | undefined;
  repoShapeForGoal: (goal: Goal) => string | undefined;
  repoRoot?: string;
  knowledge?: KnowledgeCoverageGateway;
  /** The target repo has no project yet, so the split must scaffold one first. */
  emptyTarget?: boolean;
  /**
   * The decide checkpoint's verify-on-read gateway (carries `headSha`, which the
   * coverage gateway does not). Omit to skip the decide checkpoint — the decision
   * is then derived exactly as before.
   */
  checkpointKnowledge?: CheckpointVerifyGateway | undefined;
  /** The tree's shared HEAD-SHA memo across decide / split / integrate checkpoints. */
  checkpointShaMemo?: CheckpointShaMemo;
  debitUsage: (usage: Usage) => void;
  hasReachedCeiling: () => boolean;
}): Promise<DecisionPhaseResult> {
  if (isKnowledgeRefresh(params.goal)) return refreshDecision(params.goal);

  let decision: Decision;
  let terracedLoserFindings: string[] = [];
  let decideUsage: Usage | undefined;
  let offered: SplitPattern | null = null;
  let pattern: string | null = null;
  const goalShape = params.typeDef.leafOnly
    ? null
    : specShape(params.goal, { emptyRepo: params.emptyTarget === true });

  if (goalShape === null) {
    decision = { kind: 'satisfy' };
  } else {
    // Decide checkpoint (DESIGN "checkpoint consistency"): re-read the facts this
    // decision depends on before deriving it, so a decomposition is never planned
    // against a fact a sibling or a human already moved. A caught drift refreshes
    // the fact first; the split gate that follows re-verifies and sequences the
    // refresh children ahead of fan-out, so the decision acts on fresh knowledge.
    await verifyKnowledgeAtDecide(params);
    offered = await consultPatterns({ ...params, goalShape });
    const derived = await deriveDecision(params, offered);
    if (derived.kind === 'ceiling') {
      return derived;
    }
    decision = derived.decision;
    terracedLoserFindings = derived.terracedLoserFindings;
    decideUsage = derived.decideUsage;
  }

  if (decision.kind === 'block' && params.typeDef.family === 'comprehend') {
    await appendDecided(params, decision, decideUsage);
    decision = { kind: 'satisfy' };
  }

  const mustDecompose = await runMustDecomposeGuard({
    enabled: params.typeDef.mustDecompose === true,
    goal: params.goal,
    decision,
    decideUsage,
    tier: params.tier,
    skill: params.skillForGoalType(params.goal.type),
    repoShape: params.repoShapeForGoal(params.goal),
    ...(offered !== null ? { patternHint: offered } : {}),
    brain: params.brain,
    store: params.store,
    now: params.now,
    debitUsage: params.debitUsage,
    hasReachedCeiling: params.hasReachedCeiling,
  });
  if (mustDecompose.kind === 'ceiling') {
    return { kind: 'ceiling' };
  }
  if (mustDecompose.kind === 'blocked') {
    return { kind: 'emitted', report: mustDecompose.report };
  }
  if (mustDecompose.kind === 'adopted') {
    decision = mustDecompose.decision;
    decideUsage = mustDecompose.decideUsage;
  }

  if (decision.kind === 'split') {
    const accepted = await acceptSplitDecision({
      goal: params.goal,
      typeDef: params.typeDef,
      decision,
      decideUsage,
      tier: params.tier,
      registry: params.registry,
      brain: params.brain,
      store: params.store,
      now: params.now,
      ...(params.repoRoot !== undefined ? { repoRoot: params.repoRoot } : {}),
      ...(params.knowledge !== undefined ? { knowledge: params.knowledge } : {}),
      ...(params.emptyTarget !== undefined ? { emptyTarget: params.emptyTarget } : {}),
      goldenCapture: params.goldenCapture,
      ...(params.brainConfig !== undefined ? { brainConfig: params.brainConfig } : {}),
      debitUsage: params.debitUsage,
      hasReachedCeiling: params.hasReachedCeiling,
    });
    if (accepted.kind === 'ceiling') {
      return { kind: 'ceiling' };
    }
    if (accepted.kind === 'emitted') {
      return { kind: 'emitted', report: accepted.report };
    }
    decision = accepted.decision;
    decideUsage = accepted.decideUsage;
    if (goalShape !== null && accepted.steps.length > 0) pattern = patternKey(goalShape, accepted.steps);
  }

  return {
    kind: 'ready',
    decision,
    decideUsage,
    terracedLoserFindings,
    pattern,
  };
}

/** A refresh lists its own parts, so there is nothing to decide, judge, or remember as a pattern. */
function refreshDecision(goal: Goal): DecisionPhaseResult {
  return {
    kind: 'ready',
    decision: { kind: 'split', children: refreshChildren(goal) },
    decideUsage: undefined,
    terracedLoserFindings: [],
    pattern: null,
  };
}

type DerivedDecisionResult =
  | {
      kind: 'derived';
      decision: Decision;
      decideUsage: Usage | undefined;
      terracedLoserFindings: string[];
    }
  | { kind: 'ceiling' };

async function deriveDecision(
  params: Parameters<typeof resolveDecisionPhase>[0],
  pattern: SplitPattern | null,
): Promise<DerivedDecisionResult> {
  const baseCtx = buildDecisionContext({
    goal: params.goal,
    typeDef: params.typeDef,
    tier: params.tier,
    pattern,
    skill: params.skillForGoalType(params.goal.type),
    repoShape: params.repoShapeForGoal(params.goal),
  });

  const scan = params.typeDef.scan;
  if (scan !== undefined && shouldRunTerracedScan({
    scan,
    memoStatus: deriveMemoStatus(pattern),
    hasJudgeSplit: params.registry.has('judge-split'),
  })) {
    const scanResult = await runTerracedScan({
      goal: params.goal,
      k: scan.k,
      lenses: scan.lenses,
      baseCtx,
      tier: params.tier,
      brain: params.brain,
      registry: params.registry,
      store: params.store,
      now: params.now,
      goldenCapture: params.goldenCapture,
      ...(params.brainConfig !== undefined ? { brainConfig: params.brainConfig } : {}),
      debitUsage: params.debitUsage,
      hasReachedCeiling: params.hasReachedCeiling,
    });
    if ('ceiling' in scanResult) {
      return { kind: 'ceiling' };
    }
    return {
      kind: 'derived',
      decision: scanResult.decision,
      decideUsage: scanResult.winnerUsage,
      terracedLoserFindings: scanResult.loserFindings,
    };
  }

  const first = await decideOnce(params, baseCtx);
  if (first.kind === 'ceiling') return first;

  // A split that leaves the signed structure is sent back once. What comes back
  // stands, and the split eval judges it like any other.
  const correction = signedSplitCorrection(pattern, first.decision, params);
  if (correction === null) return first;
  await appendDecided(params, first.decision, first.decideUsage);
  return decideOnce(params, { ...baseCtx, decideCorrection: correction });
}

async function decideOnce(
  params: Parameters<typeof resolveDecisionPhase>[0],
  ctx: BrainContext,
): Promise<DerivedDecisionResult> {
  const result = await params.brain.decide(params.goal, ctx);
  params.debitUsage(result.usage);
  if (params.hasReachedCeiling()) {
    await appendDecided(params, result.value, result.usage);
    return { kind: 'ceiling' };
  }
  return { kind: 'derived', decision: result.value, decideUsage: result.usage, terracedLoserFindings: [] };
}

/**
 * Fire the decide checkpoint's verify-on-read. Records a `knowledge-checked`
 * event (checkpoint: 'decide') for every fact that drifted since the last
 * checkpoint, and — on a self-validation failure — mints the refresh the split
 * gate will sequence ahead of fan-out. A no-op when no knowledge is wired, when
 * there is no repo, or when HEAD has not moved (the SHA memo's fast path), so a
 * run without knowledge is byte-identical to before.
 */
async function verifyKnowledgeAtDecide(
  params: Parameters<typeof resolveDecisionPhase>[0],
): Promise<void> {
  if (params.checkpointKnowledge === undefined) return;
  await verifyKnowledgeAtCheckpoint({
    goal: params.goal,
    repoRoot: params.repoRoot ?? '',
    knowledge: params.checkpointKnowledge,
    checkpoint: 'decide',
    shaMemo: params.checkpointShaMemo ?? new Map<string, string>(),
    store: params.store,
    now: params.now,
  });
}

async function appendDecided(
  params: { goal: Goal; store: EventStore; now: () => number },
  decision: Decision,
  usage: Usage | undefined,
): Promise<void> {
  await params.store.append({
    type: 'decided',
    at: params.now(),
    goalId: params.goal.id,
    decision,
    ...(usage !== undefined ? { usage } : {}),
  });
}
