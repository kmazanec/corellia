/**
 * On whose behalf a commission runs.
 *
 * A user needs write access to the repo, and the job belongs to the org whose
 * installation covers it. The operator may commission any repo a worker serves;
 * when an App is configured, GitHub is asked which installation covers the repo,
 * so the job still lands in the right org. A repo no installation covers makes an
 * operator's job: it belongs to no org and runs on the worker's own credentials.
 */

import type { Context } from 'hono';

import type { EnqueueOptions } from '../factory.js';
import type { Identity } from '../identity/identity.js';
import type { ApiEnv } from './auth.js';
import { refuse, requireRepoPermission } from './authorization.js';

export type Commissioner = Pick<EnqueueOptions, 'orgId' | 'commissionedBy'>;

export async function commissionerFor(c: Context<ApiEnv>, repo: string, identity: Identity | undefined): Promise<Commissioner> {
  const grant = await requireRepoPermission(c, repo, 'write');
  const login = c.get('caller').user?.login;
  const orgId = grant?.orgId ?? (await coveringOrg(repo, identity));
  return { ...(orgId === undefined ? {} : { orgId }), ...(login === undefined ? {} : { commissionedBy: login }) };
}

async function coveringOrg(repo: string, identity: Identity | undefined): Promise<string | undefined> {
  if (identity === undefined || (await identity.apps.current()) === null) return undefined;
  const org = await identity.installations.covering(repo).catch(() => refuse(503, `GitHub could not say who ${repo} belongs to; try again shortly`));
  if (org !== null && org.status !== 'active') refuse(422, `the App installation on ${org.login} is ${org.status}`);
  return org?.id;
}
