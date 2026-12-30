/**
 * Separates what a tree broke from what was already broken (ADR-032).
 *
 * A script criterion that is red this round is run once on the commit the tree
 * started from. If it was red there with the same failures, it is a standing
 * failure: it neither counts as met nor holds the tree. Everything else stays
 * unmet, with what the comparison showed added to its detail:
 *
 *   - a failure the base run did not have is the tree's own;
 *   - a script that was red before but whose failures cannot be compared proves
 *     nothing either way, so it is not excused and the person is told;
 *   - a script the commission declares, or asks to have pass, is part of the work;
 *   - so is a criterion that the last job on the pull request did not meet (ADR-066).
 *
 * A check on a file is normally the work itself, so it is red before the work and
 * that excuses nothing. One a revision carries is different: the pull
 * request met it once, so where its branch did not when the revision began, somebody
 * changed that since, and it is a standing failure too.
 */

import type { CheckContext } from '../../contract/goal-type.js';
import type { Goal } from '../../contract/goal.js';
import type { Report, StandingFailure } from '../../contract/report.js';
import type { ScriptResult } from '../../contract/tool.js';
import type { AcceptanceCriterion } from '../../library/acceptance-criteria.js';
import { goalText } from '../../library/anchor-grounding.js';
import { isBindingCheck } from '../../library/commission-checks.js';
import { asksForPassing } from '../../library/repair-request.js';
import { askedOf } from '../../library/revise-pr-spec.js';
import { compareFailures } from '../../library/script-failures.js';

/** Enough to recognise what is broken without copying a whole failing suite. */
const MAX_NAMED = 10;

type CheckResult = { id: string; ok: boolean; detail: string };

/** Keeps each script's own result, which a check reduces to a pass or a fail. */
export function observeScripts(ctx: CheckContext | undefined): {
  ctx: CheckContext | undefined;
  results: ReadonlyMap<string, ScriptResult>;
} {
  const results = new Map<string, ScriptResult>();
  const runScript = ctx?.runScript;
  if (runScript === undefined) return { ctx, results };
  const observed = async (name: string): Promise<ScriptResult> => {
    const result = await runScript(name);
    results.set(name, result);
    return result;
  };
  return { ctx: { ...ctx, runScript: observed }, results };
}

/** Split the round's results into the ones the tree answers for and the ones that were red before it. */
export async function setAsideStandingFailures(params: {
  goal: Goal;
  criteria: AcceptanceCriterion[];
  checkResults: CheckResult[];
  /** The criteria an earlier delivery already met. */
  carried: ReadonlySet<string>;
  /** Those of them it did not meet, which excuse nothing. */
  owed: ReadonlySet<string>;
  scriptResults: ReadonlyMap<string, ScriptResult>;
  runScriptAtBase: CheckContext['runScriptAtBase'];
  fileAtBase: CheckContext['fileAtBase'];
}): Promise<{ counted: CheckResult[]; standing: StandingFailure[] }> {
  const counted: CheckResult[] = [];
  const standing: StandingFailure[] = [];
  for (const result of params.checkResults) {
    const check = params.criteria.find((criterion) => criterion.id === result.id)?.check;
    if (!result.ok && params.owed.has(result.id)) {
      counted.push(withNote(result, 'The pull request has never met this, so it counts although it was failing before this work began.'));
      continue;
    }
    if (!result.ok && check !== undefined && 'file' in check && params.carried.has(result.id) && wasRed(params.fileAtBase, check)) {
      standing.push({ criterionId: result.id, file: check.file, failures: [result.detail] });
      continue;
    }
    if (result.ok || check === undefined || !('script' in check) || isBindingCheck(check, params.goal)) {
      counted.push(result);
      continue;
    }
    const judged = await judgeRedScript(params, check.script, result);
    if ('standing' in judged) standing.push(judged.standing);
    else counted.push(judged);
  }
  return { counted, standing };
}

/** Whether the file was already not as the check says on the commit the tree started from. One that cannot be read there excuses nothing. */
function wasRed(fileAtBase: CheckContext['fileAtBase'], check: { file: string; anchor?: string }): boolean {
  const before = fileAtBase?.(check.file);
  if (before === undefined) return false;
  return before === null || !before.includes(check.anchor ?? '');
}

async function judgeRedScript(
  params: Parameters<typeof setAsideStandingFailures>[0],
  script: string,
  result: CheckResult,
): Promise<CheckResult | { standing: StandingFailure }> {
  if (asksForPassing(goalText(askedOf(params.goal)), script)) {
    return withNote(result, `The commission asks for "${script}" to pass, so it counts even where it was failing before.`);
  }
  const now = params.scriptResults.get(script);
  const before = now === undefined ? null : ((await params.runScriptAtBase?.(script)) ?? null);
  if (now === undefined || before === null || before.ok) return result;

  const comparison = compareFailures(before, now);
  switch (comparison.kind) {
    case 'same':
      return { standing: { criterionId: result.id, script, failures: comparison.failures } };
    case 'new':
      return withNote(
        result,
        `"${script}" was already failing before this work began. These failures are new since then: ${named(comparison.failures)}.`,
      );
    case 'incomparable':
      return withNote(
        result,
        `"${script}" was already failing before this work began, but the two runs cannot be compared ` +
          `(${comparison.reason}), so nothing shows whether this work broke it too. If nothing in scope ` +
          'can make it pass, ask the person who commissioned this instead of planning around it.',
      );
  }
}

/** The line a judge reads for a check that was set aside. */
export function standingFailureLine(claim: string, standing: StandingFailure): string {
  return (
    `- [STANDING FAILURE] ${standing.criterionId}: ${claim} (${subjectOf(standing)} was red before this work ` +
    `began and still fails in the same way: ${named(standing.failures)}. It is not counted)`
  );
}

/** Tell the person who commissioned the work what was broken before it, and still is. */
export function withStandingFailures(report: Report, standing: StandingFailure[]): Report {
  if (standing.length === 0) return report;
  return {
    ...report,
    standingFailures: standing,
    findings: [...report.findings, ...standing.map(standingFailureNote)],
  };
}

export function standingFailureNote(standing: StandingFailure): string {
  return `${subjectOf(standing)} was failing before this work began and still is: ${named(standing.failures)}`;
}

function subjectOf({ criterionId, script, file }: StandingFailure): string {
  if (script !== undefined) return `"${script}"`;
  return file === undefined ? `"${criterionId}"` : `the check on "${file}"`;
}

function withNote(result: CheckResult, note: string): CheckResult {
  return { ...result, detail: `${note}\n${result.detail}` };
}

function named(failures: string[]): string {
  const shown = failures.slice(0, MAX_NAMED).join('; ');
  return failures.length > MAX_NAMED ? `${shown}; and ${failures.length - MAX_NAMED} more` : shown;
}
