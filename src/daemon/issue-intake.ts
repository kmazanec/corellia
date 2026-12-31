/**
 * The front door's issue form: `POST /intents` with `{ "issue": "<slug>" }`
 * commissions a backlog issue of the repo this front door serves, instead of a
 * full CommissionInput.
 */

import type { Intent } from '../contract/goal.js';
import { commissionFromIssue, type IssueCommissionRequest, type IssueCommissionResult } from '../listener/issue-commission.js';

const INTENTS: readonly Intent[] = ['production', 'spike', 'characterization'];

export function isIssueForm(body: unknown): body is Record<string, unknown> {
  return body !== null && typeof body === 'object' && 'issue' in body;
}

/** Resolve an issue form against `repoRoot`, or say why it cannot be commissioned. */
export async function commissionIssueForm(
  body: Record<string, unknown>,
  repoRoot: string | undefined,
): Promise<IssueCommissionResult> {
  if (repoRoot === undefined) return { ok: false, message: 'this front door serves no repository to read issues from' };
  const request = readIssueForm(body);
  return typeof request === 'string' ? { ok: false, message: request } : commissionFromIssue(repoRoot, request);
}

/** The typed request, or the first problem with it. */
function readIssueForm(body: Record<string, unknown>): IssueCommissionRequest | string {
  const { issue, scope, spendCeilingUsd, intent } = body;
  if (typeof issue !== 'string') return '"issue" must be the slug of a file in docs/issues/';
  if (scope !== undefined && !(Array.isArray(scope) && scope.every((s) => typeof s === 'string'))) {
    return '"scope" must be a string[]';
  }
  if (spendCeilingUsd !== undefined && !(typeof spendCeilingUsd === 'number' && spendCeilingUsd > 0 && isFinite(spendCeilingUsd))) {
    return '"spendCeilingUsd" must be a positive number';
  }
  if (intent !== undefined && !isIntent(intent)) return `"intent" must be one of: ${INTENTS.join(', ')}`;
  return {
    slug: issue,
    ...(scope !== undefined ? { scope: scope as string[] } : {}),
    ...(spendCeilingUsd !== undefined ? { spendCeilingUsd } : {}),
    ...(intent !== undefined ? { intent } : {}),
  };
}

function isIntent(value: unknown): value is Intent {
  return (INTENTS as readonly unknown[]).includes(value);
}
