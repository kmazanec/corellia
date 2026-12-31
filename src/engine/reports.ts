import { PERSON_ANSWER_MS, RECORDED_BRIEF_MS, type Authority, type DecisionBrief } from '../contract/decision.js';
import type { Budget, Goal } from '../contract/goal.js';
import type { Artifact, Report } from '../contract/report.js';
import type { Finding } from '../contract/verdict.js';

export function blockedReport(
  reason: string,
  findings: string[] = [],
  salvagedArtifact: Artifact | null = null,
  memoriesUsed: string[] = [],
): Report {
  return {
    // A blocked make leaf may still have written partial work to the worktree;
    // carry it as a draft artifact so a resume starts from the partial work
    // instead of an empty worktree, rather than discarding it as null.
    artifact: salvagedArtifact,
    proof: [],
    lessons: [],
    // A blocked goal teaches nothing it can vouch for, but what it leaned on is
    // named so the failure counts against it.
    memoriesUsed,
    blockers: [reason],
    findings,
    learned: '',
  };
}

export function buildReport(
  artifact: Artifact,
  said: Pick<Report, 'lessons' | 'memoriesUsed'> = { lessons: [], memoriesUsed: [] },
): Report {
  return {
    artifact,
    proof: [],
    lessons: said.lessons,
    memoriesUsed: said.memoriesUsed,
    blockers: [],
    findings: [],
    learned: '',
  };
}

/** The authority gate's question. Its safe answer is no, so that is what silence means. */
export function authorityBrief(goal: Goal, wanted: Authority): DecisionBrief {
  const reason = [
    ...(wanted.goalTypes.length > 0 ? [`type "${goal.type}" carries a type-level authority gate`] : []),
    ...(wanted.paths.length > 0 ? [`it changes sensitive paths (${wanted.paths.join(', ')})`] : []),
  ].join(', and ');
  return {
    question: `Goal "${goal.title}" needs a person's authority: ${reason}. Grant or deny?`,
    options: ['grant', 'deny'],
    links: [goal.id],
    deadlineMs: PERSON_ANSWER_MS,
    authority: wanted,
    onTimeout: 'deny',
    teaching: {
      finding: reason,
      confidence: 'high',
      costs: 'grant: this commission may do that, and nothing beyond it; deny: the goal is blocked',
      recommendation: 'deny',
    },
  };
}

/** The spend ceiling's question: whether the work is worth as much again. */
export function ceilingBrief(goal: Goal, spentUsd: number, ceilingUsd: number): DecisionBrief {
  const ceiling = `$${ceilingUsd.toFixed(2)}`;
  return {
    question:
      `Tree spend ceiling of ${ceiling} reached (spent $${spentUsd.toFixed(4)}) before the work was done. ` +
      `Run it again with up to ${ceiling} more, or stop here?`,
    options: ['continue', 'deny'],
    links: [goal.id],
    deadlineMs: PERSON_ANSWER_MS,
    waits: true,
    onTimeout: 'deny',
  };
}

export function unknownTypeBrief(goal: Goal): DecisionBrief {
  return {
    question: `Unknown goal type: "${goal.type}". How should this goal be handled?`,
    options: ['deny', 'park', 'bounce'],
    links: [goal.id],
    deadlineMs: RECORDED_BRIEF_MS,
    onTimeout: 'deny',
  };
}

export function exhaustedBrief(goal: Goal, dim: keyof Budget | 'comprehension'): DecisionBrief {
  return {
    question: `Goal "${goal.title}" exhausted its ${dim} budget. How should it be handled?`,
    options: ['deny', 'park', 'bounce'],
    links: [goal.id],
    deadlineMs: RECORDED_BRIEF_MS,
    onTimeout: 'deny',
  };
}

export function escalatedBrief(goal: Goal, finding: Finding): DecisionBrief {
  return {
    question: `Goal "${goal.title}" has an escalated finding requiring human decision: "${finding.title}"`,
    options: ['accept', 'deny'],
    links: [goal.id],
    deadlineMs: PERSON_ANSWER_MS,
    waits: true,
    onTimeout: 'deny',
  };
}

export function isomorphicBrief(goal: Goal, signature: string): DecisionBrief {
  return {
    question: `Goal "${goal.title}" is repeating the same failure (signature: "${signature}"). Needs human resolution.`,
    options: ['deny', 'park', 'bounce'],
    links: [goal.id],
    deadlineMs: RECORDED_BRIEF_MS,
    onTimeout: 'deny',
  };
}

export function nonConvergenceBrief(goal: Goal, diagnosis?: string): DecisionBrief {
  // When the producer diagnosed WHY it could not converge (canonically an empty
  // artifact it could not fill — truncation, refusal, parse-drop), name that cause
  // in the brief instead of the bare "no actionable repair", so the operator sees
  // the real failure mode (issue design-arch-empty-artifact-block).
  const base = `Goal "${goal.title}" failed at the highest tier`;
  const question =
    diagnosis !== undefined
      ? `${base} — ${diagnosis} How should it be handled?`
      : `${base} with no actionable repair — it cannot converge. How should it be handled?`;
  return {
    question,
    options: ['deny', 'park', 'bounce'],
    links: [goal.id],
    deadlineMs: RECORDED_BRIEF_MS,
    onTimeout: 'deny',
  };
}
