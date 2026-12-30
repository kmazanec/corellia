/**
 * Deterministic checks and acceptance criteria answered from the log. A replay has
 * no worktree to run them in, so each reports the result it had in the recording.
 * Which checks a goal type runs, in what order, and what the engine does with the
 * results are today's.
 */

import type { FactoryEvent } from '../contract/events.js';
import type { DeterministicCheck, Registry } from '../contract/goal-type.js';
import type { Verdict } from '../contract/verdict.js';
import type { CriterionRunner } from '../engine/milestone/round-assessment.js';
import { createRegistry } from '../library/registry.js';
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

/** Each acceptance criterion passes or fails as the goal's next round assessment says it did. */
export function recordedCriteria(tapeFor: (goalId: string) => GoalTape): CriterionRunner {
  return async (criterion, goal) => {
    const assessed = tapeFor(goal.id).upcoming().find((e) => e.type === 'round-assessed');
    const unmet = assessed?.type === 'round-assessed' && assessed.diffDigest.includes(`unmet:${criterion.id}`);
    return { ok: !unmet, detail: unmet ? 'unmet in the recorded round' : 'met in the recorded round' };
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
