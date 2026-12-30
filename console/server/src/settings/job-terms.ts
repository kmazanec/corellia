/**
 * What a repo's admins settled for every job on it (ADR-054), put on one job:
 * whether a person asked for it or approved the factory's proposal of it.
 */

import type { CommissionInput, RepoSettings } from '../factory.js';

export type JobTerms = Pick<RepoSettings, 'ceilingUsd' | 'declaredScripts' | 'declaredCaptures'>;

/** The job under the repo's settings, or why it breaks them. Scripts and captures come only from there. */
export function underRepoTerms(input: CommissionInput, repo: string, terms: JobTerms): { input: CommissionInput } | { problem: string } {
  const { ceilingUsd, declaredScripts, declaredCaptures } = terms;
  if (ceilingUsd !== null && (input.spendCeilingUsd ?? 0) > ceilingUsd) return { problem: `${repo} allows at most $${ceilingUsd} a job` };
  const spendCeilingUsd = input.spendCeilingUsd ?? ceilingUsd;
  return { input: { ...input, ...(spendCeilingUsd === null ? {} : { spendCeilingUsd }), declaredScripts, declaredCaptures } };
}
