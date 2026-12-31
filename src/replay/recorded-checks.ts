/**
 * Deterministic checks and acceptance criteria answered from the log. A replay has
 * no worktree to run them in, so each reports the result it had in the recording.
 * Which checks a goal type runs, in what order, and what the engine does with the
 * results are today's.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { DeterministicCheck, Registry } from '../contract/goal-type.js';
import type { Verdict } from '../contract/verdict.js';
import type { RoundChecks } from '../engine/milestone/round-assessment.js';
import { commissionNeedResults } from '../library/declared-needs-checks.js';
import { createRegistry } from '../library/registry.js';
import { revisionCheckIds, revisionOf } from '../library/revise-pr-spec.js';
import type { GoalTape } from './recorded-run.js';

type CheckResult = Awaited<ReturnType<DeterministicCheck['run']>>;

const MERGE_SIGNATURE = 'comprehend-merge:';

/** The same goal types, with every deterministic check answered from the goal's recording. */
export function withRecordedChecks(registry: Registry, tapeFor: (goalId: string) => GoalTape): Registry {
  return createRegistry(
    registry.names().map((name) => {
      const typeDef = registry.get(name);
      return {
        ...typeDef,
        deterministic: typeDef.deterministic.map((check) => ({
          name: check.name,
          run: async (goal) => recordedCheckResult(check.name, tapeFor(goal.id).upcoming()[0]),
        })),
      };
    }),
  );
}

/** Each criterion and declared need passes, fails, or is set aside as the goal's next round assessment says it was. */
export function recordedRoundChecks(tapeFor: (goalId: string) => GoalTape): RoundChecks {
  const digestOf = (goalId: string): string[] => {
    const assessed = tapeFor(goalId).upcoming().find((e) => e.type === 'round-assessed');
    return assessed?.type === 'round-assessed' ? assessed.diffDigest : [];
  };
  const wasSetAside = (goalId: string, id: string): boolean => digestOf(goalId).includes(`standing:${id}`);
  const recorded = (goalId: string, id: string): { ok: boolean; detail: string } => {
    const red = digestOf(goalId).includes(`unmet:${id}`) || wasSetAside(goalId, id);
    return { ok: !red, detail: red ? 'unmet in the recorded round' : 'met in the recorded round' };
  };
  return {
    criterion: async (criterion, goal) => recorded(goal.id, criterion.id),
    // Asked with no worktree, the needs are all unmet; which ones there are is still today's answer.
    needs: async (goal) =>
      (await commissionNeedResults(goal, null, undefined)).map(({ id }) => ({ id, ...recorded(goal.id, id) })),
    revision: async (goal) => {
      const revision = revisionOf(goal);
      return revision === null ? [] : revisionCheckIds(revision).map((id) => ({ id, ...recorded(goal.id, id) }));
    },
    // The log names the criterion, not what failed in it.
    setAside: async ({ goal, criteria, checkResults }) => ({
      counted: checkResults.filter(({ id }) => !wasSetAside(goal.id, id)),
      standing: criteria.flatMap(({ id, check }) => {
        if (!wasSetAside(goal.id, id) || 'capture' in check) return [];
        return [{ criterionId: id, ...('script' in check ? { script: check.script } : { file: check.file }), failures: [] }];
      }),
    }),
  };
}

function recordedCheckResult(name: string, next: FactoryEvent | undefined): CheckResult {
  const failure = next?.type === 'deterministic-checked' ? recordedFailure(name, next.verdict) : undefined;
  return failure ?? { ok: true, detail: 'no failure recorded' };
}

/** The gate titles a finding `<check>: <detail>`; the comprehend merge keeps its failures in the signature. */
function recordedFailure(name: string, verdict: Verdict): CheckResult | undefined {
  const title = `${name}: `;
  const finding = verdict.findings.find((f) => f.title.startsWith(title));
  if (finding !== undefined) {
    return {
      ok: false,
      detail: finding.title.slice(title.length),
      ...(finding.prescription !== undefined ? { prescription: finding.prescription } : {}),
    };
  }

  const merge = verdict.failureSignature?.startsWith(MERGE_SIGNATURE)
    ? verdict.failureSignature.slice(MERGE_SIGNATURE.length)
    : '';
  const mergeTitle = `comprehend-merge ${title}`;
  const start = merge.indexOf(mergeTitle);
  if (start === -1) return undefined;
  const detail = merge.slice(start + mergeTitle.length);
  const end = detail.indexOf(',comprehend-merge ');
  return { ok: false, detail: end === -1 ? detail : detail.slice(0, end) };
}
