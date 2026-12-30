/**
 * On whose behalf a commission runs.
 *
 * A user needs write access to the repo, and the job belongs to the org whose
 * installation covers it. For the operator, when an App is configured, GitHub is
 * asked which installation covers the repo, so the job still lands in the right
 * org. A repo no installation covers makes an operator's job: it belongs to no org
 * and runs on the worker's own credentials.
 */

import type { Context } from 'hono';

import type { EnqueueOptions } from '../factory.js';
import type { Identity } from '../identity/identity.js';
import type { Org } from '../identity/installations.js';
import type { ApiEnv } from './auth.js';
import { refuse, requireRepoPermission } from './authorization.js';

export type Commissioner = Pick<EnqueueOptions, 'orgId' | 'repoId' | 'commissionedBy' | 'commissionedById'>;

export async function commissionerFor(c: Context<ApiEnv>, repo: string, identity: Identity | undefined): Promise<Commissioner> {
  const grant = await requireRepoPermission(c, repo, 'write');
  const { user } = c.get('caller');
  const orgId = grant?.orgId ?? (await coveringOrg(repo, identity))?.id;
  return {
    ...(orgId === undefined ? {} : { orgId }),
    ...(grant === null ? {} : { repoId: grant.repoId }),
    ...(user === null ? {} : { commissionedBy: user.login, commissionedById: user.id }),
  };
}

/** The org whose active installation covers `repo`, as GitHub says now, or null when none does. */
export async function coveringOrg(repo: string, identity: Identity | undefined): Promise<Org | null> {
  if (identity === undefined || (await identity.apps.current()) === null) return null;
  const org = await identity.installations.covering(repo).catch(() => refuse(503, `GitHub could not say who ${repo} belongs to; try again shortly`));
  if (org !== null && org.status !== 'active') refuse(422, `the App installation on ${org.login} is ${org.status}`);
  return org;
}
