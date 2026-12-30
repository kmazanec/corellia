/**
 * Whether a commission can run at all, settled before it is queued (ADR-054).
 *
 * An org's job needs a repo its admins have enabled, a model key its jobs may
 * spend, and room under its spend caps (ADR-063). Refusing here, with who can fix it, beats queueing a job no worker will
 * take. The operator's own jobs, on a repo no installation covers, need what they
 * always have: a worker pinned to that repo, which brings its own credentials.
 */

import type { CommissionInput, JobQueue, RepoSettings } from '../factory.js';
import type { Identity } from '../identity/identity.js';
import { refuse } from './authorization.js';
import type { Commissioner } from './commissioner.js';

/** The key workers claim the repo by, and what its admins settled for its jobs. */
export interface CommissionTerms {
  repo: string;
  settings: RepoSettings | null;
}

export async function commissionTerms(repo: string, orgId: string | undefined, identity: Identity | undefined, queue: JobQueue): Promise<CommissionTerms> {
  const settings = (await identity?.repos.settings(repo)) ?? null;
  if (identity === undefined || orgId === undefined) return pinnedTerms(repo, settings, queue);
  if (settings === null || settings.orgId !== orgId) return refuse(422, `${repo} is not enabled: an admin of the repo and its org can enable it in the console`);
  if (settings.status !== 'ready') refuse(422, `${settings.slug} ${standing(settings)}`);
  await requireModelKey(orgId, identity);
  return { repo: settings.slug, settings };
}

/** Refuse unless the org has a model key its jobs can run on now. */
export async function requireModelKey(orgId: string, identity: Identity): Promise<void> {
  const problem = await identity.modelKeys.problem(orgId);
  if (problem !== null) refuse(422, problem);
}

/** Refuse a commission its org's spend caps could not fund even with nothing else running. */
export async function requireRoomUnderCaps(commissioner: Commissioner, input: CommissionInput, identity: Identity | undefined): Promise<void> {
  if (identity === undefined || commissioner.orgId === undefined) return;
  const problem = await identity.spendCaps.commissionProblem(commissioner.orgId, commissioner.commissionedBy ?? null, input);
  if (problem !== null) refuse(422, problem);
}

/** Put a repo's settings on a commission. Scripts and captures come only from there. */
export function underSettings(input: CommissionInput, settings: RepoSettings | null): CommissionInput {
  if (settings === null) return input;
  const { ceilingUsd, declaredScripts, declaredCaptures } = settings;
  if (ceilingUsd !== null && (input.spendCeilingUsd ?? 0) > ceilingUsd) refuse(422, `${settings.slug} allows at most $${ceilingUsd} a job`);
  const spendCeilingUsd = input.spendCeilingUsd ?? ceilingUsd;
  return { ...input, ...(spendCeilingUsd === null ? {} : { spendCeilingUsd }), declaredScripts, declaredCaptures };
}

async function pinnedTerms(repo: string, settings: RepoSettings | null, queue: JobQueue): Promise<CommissionTerms> {
  if (settings !== null) return refuse(422, `the App is no longer installed on ${settings.slug}: install it again, then enable the repo`);
  const pinned = (await queue.workers()).some((w) => w.repos.includes(repo));
  return pinned ? { repo, settings: null } : refuse(422, `no registered worker serves ${repo}`);
}

function standing({ status, lastError }: RepoSettings): string {
  switch (status) {
    case 'disabled':
      return 'is disabled: an admin of the repo and its org can enable it again';
    case 'revoked':
      return 'was dropped because the App lost access to it: an admin of the repo and its org can enable it again';
    case 'error':
      return `cannot take jobs${lastError === null ? '' : ` (${lastError})`}: an admin of the repo and its org can enable it again`;
    default:
      return 'is still being prepared; try again shortly';
  }
}
