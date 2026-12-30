import type { Brain, BrainContext } from '../../contract/brain.js';
import type { DeclaredCaptures } from '../../contract/capture.js';
import type { EventStore } from '../../contract/events.js';
import type { Goal, Tier, Usage } from '../../contract/goal.js';
import type { CheckContext, Registry } from '../../contract/goal-type.js';
import type { Artifact, StandingFailure } from '../../contract/report.js';
import type { Verdict } from '../../contract/verdict.js';
import { criterionToCheck, type AcceptanceCriterion } from '../../library/acceptance-criteria.js';
import { criteriaNeedVision } from '../../library/capture-vision.js';
import { criteriaHeldTo } from '../../library/carried-criteria.js';
import { withCommissionChecks } from '../../library/commission-checks.js';
import { commissionNeedResults } from '../../library/declared-needs-checks.js';
import { revisionOf } from '../../library/revise-pr-spec.js';
import { appendGoldenCandidate, enrichRubric } from '../judge-support.js';
import {
  proposeAnchorAmendments,
  withMovedAnchors,
  type AnchorAmendment,
  type AnchorAmendmentState,
} from './anchor-amendment.js';
import { observeScripts, setAsideStandingFailures, standingFailureLine } from './standing-failures.js';

type CheckResult = { id: string; ok: boolean; detail: string };

export interface RoundAssessment {
  passingCount: number;
  criteriaTotal: number;
  judgeVerdict: Verdict;
  criteria: AcceptanceCriterion[];
  /** The checks the round answers for: every criterion except the standing failures. */
  checkResults: { id: string; ok: boolean; detail: string }[];
  standing: StandingFailure[];
  diffDigest: string[];
}

/** Runs one acceptance criterion against the round's merged artifact. */
export type CriterionRunner = (
  criterion: AcceptanceCriterion,
  goal: Goal,
  artifact: Artifact | null,
  checkContext: CheckContext | undefined,
) => Promise<{ ok: boolean; detail: string }>;

/** How a round's checks are run. */
export interface RoundChecks {
  criterion: CriterionRunner;
  /** Whether the round holds what the commission declared it needs from outside. */
  needs: (goal: Goal, artifact: Artifact | null, checkContext: CheckContext | undefined) => Promise<CheckResult[]>;
  /** How far a revision of a pull request has got with it. Empty for any other goal. */
  revision: (goal: Goal, checkContext: CheckContext | undefined) => Promise<CheckResult[]>;
  /** Which red criteria were red before the work began, and so do not count. */
  setAside: typeof setAsideStandingFailures;
}

const IN_SANDBOX: RoundChecks = {
  criterion: (criterion, goal, artifact, checkContext) => criterionToCheck(criterion).run(goal, artifact, checkContext),
  needs: commissionNeedResults,
  revision: async (_goal, checkContext) => (await checkContext?.revision?.results()) ?? [],
  setAside: setAsideStandingFailures,
};

export async function assessMilestoneRound(params: {
  goal: Goal;
  criteriaArtifact: Artifact | null;
  mergedArtifact: Artifact | null;
  registry: Registry;
  brain: Brain;
  store: EventStore;
  now: () => number;
  checkContext: CheckContext | undefined;
  /** Omit to run the checks in the sandbox. */
  roundChecks?: RoundChecks | undefined;
  goldenCapture: boolean;
  /** Lets a stale anchor move (ADR-062). Absent when the goal has no worktree. */
  amendable?: AnchorAmendmentState;
  brainConfig?: { modelByTier?: Record<string, string> };
  debitUsage: (usage: Usage) => void;
}): Promise<RoundAssessment> {
  const held = criteriaHeldTo(params.goal, params.criteriaArtifact);
  // What the commission declared is held to every round, whether or not the author
  // of the criteria mentioned it. It never stands in for the criteria: with none
  // frozen the round has nothing to be done against.
  const minted = withCommissionChecks(held.criteria, params.goal);
  const { amendable, roundChecks = IN_SANDBOX } = params;
  let criteria = amendable === undefined ? minted : withMovedAnchors(minted, amendable.moved);
  const scripts = observeScripts(params.checkContext);
  const { counted, standing } = await roundChecks.setAside({
    goal: params.goal,
    criteria,
    checkResults: await runCriteriaChecks({
      goal: params.goal,
      artifact: params.mergedArtifact,
      criteria,
      checkContext: scripts.ctx,
      runCriterion: roundChecks.criterion,
    }),
    carried: held.carried,
    owed: held.owed,
    scriptResults: scripts.results,
    runScriptAtBase: params.checkContext?.runScriptAtBase,
    fileAtBase: params.checkContext?.fileAtBase,
  });
  const needResults =
    counted.length === 0
      ? []
      : await roundChecks.needs(params.goal, params.mergedArtifact, params.checkContext);
  // Answering a reviewer is part of a revision even where every criterion is a standing failure.
  const revisionResults = criteria.length === 0 ? [] : await roundChecks.revision(params.goal, params.checkContext);
  let checkResults = [...counted, ...needResults, ...revisionResults];
  const answerable = criteria.filter(({ id }) => !standing.some((failure) => failure.criterionId === id));
  const proposed = amendable === undefined ? [] : supportedAmendments(params.goal, answerable, checkResults, amendable);

  const judgeVerdict = await judgeAcceptanceIfAvailable({
    ...params,
    criteria,
    checkResults,
    standing,
    proposed,
    declaredCaptures: params.checkContext?.declaredCaptures,
  });
  if (amendable !== undefined && proposed.length > 0 && judgeVerdict.pass) {
    await acceptAmendments(params, proposed, amendable.moved);
    criteria = withMovedAnchors(criteria, amendable.moved);
    checkResults = await rerunAmended({ ...params, runCriterion: roundChecks.criterion }, criteria, checkResults, proposed);
  }
  const passingCount = checkResults.filter((result) => result.ok).length;
  const diffDigest = [
    ...checkResults.filter((result) => !result.ok).map((result) => `unmet:${result.id}`),
    ...standing.map((failure) => `standing:${failure.criterionId}`),
  ];

  return {
    passingCount,
    criteriaTotal: checkResults.length,
    judgeVerdict,
    criteria,
    checkResults,
    standing,
    diffDigest,
  };
}

export function iterativeAcceptanceJudge(registry: Registry, goalType: string): string {
  return registry.get(goalType).iterative!.acceptanceJudge;
}

/** No readable evidence means no amendment: the probe stays, and the criterion stays unmet. */
function supportedAmendments(
  goal: Goal,
  criteria: AcceptanceCriterion[],
  checkResults: CheckResult[],
  state: AnchorAmendmentState,
): AnchorAmendment[] {
  try {
    return proposeAnchorAmendments({ goal, criteria, checkResults, state });
  } catch {
    return [];
  }
}

async function acceptAmendments(
  params: { goal: Goal; store: EventStore; now: () => number },
  proposed: AnchorAmendment[],
  moved: Map<string, string>,
): Promise<void> {
  for (const amendment of proposed) {
    moved.set(amendment.criterionId, amendment.to);
    await params.store.append({
      type: 'criterion-amended',
      at: params.now(),
      goalId: params.goal.id,
      ...amendment,
    });
  }
}

/** Run each moved probe, so the round counts a check that ran and not an assumption. */
async function rerunAmended(
  params: {
    goal: Goal;
    mergedArtifact: Artifact | null;
    checkContext: CheckContext | undefined;
    runCriterion: CriterionRunner;
  },
  criteria: AcceptanceCriterion[],
  checkResults: CheckResult[],
  amended: AnchorAmendment[],
): Promise<CheckResult[]> {
  const ids = new Set(amended.map((amendment) => amendment.criterionId));
  const rerun = await runCriteriaChecks({
    goal: params.goal,
    artifact: params.mergedArtifact,
    criteria: criteria.filter((criterion) => ids.has(criterion.id)),
    checkContext: params.checkContext,
    runCriterion: params.runCriterion,
  });
  return checkResults.map((result) => rerun.find((fresh) => fresh.id === result.id) ?? result);
}

async function runCriteriaChecks(params: {
  goal: Goal;
  artifact: Artifact | null;
  criteria: AcceptanceCriterion[];
  checkContext: CheckContext | undefined;
  runCriterion: CriterionRunner;
}): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const criterion of params.criteria) {
    const result = await params.runCriterion(
      criterion,
      params.goal,
      params.artifact,
      params.checkContext,
    );
    results.push({ id: criterion.id, ok: result.ok, detail: result.detail });
  }
  return results;
}

async function judgeAcceptanceIfAvailable(params: {
  goal: Goal;
  mergedArtifact: Artifact | null;
  criteria: AcceptanceCriterion[];
  checkResults: CheckResult[];
  standing: StandingFailure[];
  proposed: AnchorAmendment[];
  registry: Registry;
  brain: Brain;
  store: EventStore;
  now: () => number;
  goldenCapture: boolean;
  brainConfig?: { modelByTier?: Record<string, string> };
  declaredCaptures: DeclaredCaptures | undefined;
  debitUsage: (usage: Usage) => void;
}): Promise<Verdict> {
  const judgeType = iterativeAcceptanceJudge(params.registry, params.goal.type);
  if (!params.registry.has(judgeType) || params.mergedArtifact === null) {
    return { pass: false, findings: [] };
  }

  const rubric = enrichRubric(
    params.registry,
    `Are the frozen acceptance criteria satisfied to a shippable bar for the intent: "${params.goal.title}"?${revisionNote(params.goal)}\n\nFrozen criteria and this round's deterministic check results:\n${criteriaSummary(params)}`,
    judgeType,
    params.goal.intent,
  );
  const judgeTier = params.registry.get(judgeType).tier.default;
  const judgeCtx: BrainContext = {
    tier: judgeTier,
    memories: params.goal.memories,
    // A `{ capture }` criterion feeding the judge an image (render-document,
    // screenshot-ui) forces a vision-capable model regardless of band (ADR-042 ×
    // ADR-044); absent an image-producing capture the judge resolves as usual.
    ...(criteriaNeedVision(params.criteria, params.declaredCaptures)
      ? { needs: { vision: true } }
      : {}),
  };
  const { value, usage } = await params.brain.judge(
    params.goal,
    params.mergedArtifact,
    rubric,
    judgeCtx,
  );

  if (params.goldenCapture) {
    await params.store.append({
      type: 'judge-verdict',
      at: params.now(),
      goalId: params.goal.id,
      judgeType,
      verdict: value,
      tier: judgeTier,
      usage,
    });
    await appendGoldenCandidate({
      enabled: params.goldenCapture,
      store: params.store,
      now: params.now,
      goalId: params.goal.id,
      judgeType,
      artifact: params.mergedArtifact,
      rubric,
      verdict: value,
      tier: judgeTier,
      ...(params.brainConfig !== undefined ? { brainConfig: params.brainConfig } : {}),
    });
  }

  params.debitUsage(usage);
  return value;
}

function criteriaSummary(params: {
  criteria: AcceptanceCriterion[];
  checkResults: CheckResult[];
  standing: StandingFailure[];
  proposed: AnchorAmendment[];
}): string {
  const { criteria, checkResults, standing, proposed } = params;
  const authored = criteria.map((criterion) => {
    const amendment = proposed.find((candidate) => candidate.criterionId === criterion.id);
    if (amendment !== undefined) {
      return (
        `- [PROPOSED] ${criterion.id}: ${criterion.claim} (the check looks for "${amendment.from}", a name guessed ` +
        `before the code existed; proposed instead: "${amendment.to}", because ${amendment.evidence})`
      );
    }
    const setAside = standing.find((candidate) => candidate.criterionId === criterion.id);
    if (setAside !== undefined) return standingFailureLine(criterion.claim, setAside);
    const result = checkResults.find((candidate) => candidate.id === criterion.id);
    return `- [${result?.ok ? 'PASS' : 'FAIL'}] ${criterion.id}: ${criterion.claim} (${result?.detail ?? 'not run'})`;
  });
  const required = checkResults
    .filter((result) => !criteria.some((criterion) => criterion.id === result.id))
    .map((result) => `- [${result.ok ? 'PASS' : 'FAIL'}] ${result.id}: required by the commission (${result.detail})`);
  return [...authored, ...required].join('\n');
}

/** Without this a judge reads a small change as an unfinished feature. */
function revisionNote(goal: Goal): string {
  const revision = revisionOf(goal);
  if (revision === null) return '';
  const merged = revision.items.some(({ kind }) => kind === 'conflict')
    ? ' If the base branch was merged in, the files that were in conflict must keep what each side meant, and the rest of what came with it is not this work.'
    : '';
  return (
    '\n\nThis work revises a pull request that is already open. The artifact is only what this revision changed, on top of ' +
    'what the pull request already had. Judge whether it deals with each item, and whether the pull request still does what ' +
    'it was commissioned to do. An item that asked a question needs an answer and no change. An item may be declined with a good reason.' +
    merged
  );
}
