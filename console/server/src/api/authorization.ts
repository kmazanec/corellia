/**
 * The authorization rules every route applies. Each helper either returns what
 * the route needs or refuses the request; a route never decides access itself.
 *
 * Refusals follow one rule: a caller is never told about something they may not
 * see. What they cannot see answers 404, as if it did not exist; what they can
 * see but may not change answers 403.
 *
 * A request that changes something is checked against access GitHub confirmed
 * within the mutation window; a read, within the longer read window. The factory
 * admin (the machine token, or a user who claimed it) passes every check.
 */

import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

import type { RepoPermission } from '../db/schema.js';
import type { ProposalRecord } from '../factory.js';
import { VerificationUnavailable, type OrgMembership, type RepoGrant } from '../identity/access-directory.js';
import { SessionEnded } from '../identity/sessions.js';
import type { JobView } from '../read-model/job-view.js';
import type { PgProposalQueue } from '../proposals/pg-proposal-queue.js';
import type { ReadModel } from '../read-model/read-model.js';
import type { RegisteredRepo, RepoRegistry } from '../settings/repo-registry.js';
import { changesSomething, type ApiEnv } from './auth.js';
import type { View } from './caller.js';

export type RefusalStatus = 401 | 403 | 404 | 409 | 422 | 503;

const RANK: Record<RepoPermission, number> = { read: 1, write: 2, admin: 3 };

/** End the request with `{ error }` and this status. */
export function refuse(status: RefusalStatus, message: string): never {
  throw new HTTPException(status, { res: Response.json({ error: message }, { status }) });
}

/** What the caller may see or, for a request that changes something, may change. */
export async function viewFor(c: Context<ApiEnv>): Promise<View> {
  const caller = c.get('caller');
  try {
    return await (changesSomething(c.req.method) ? caller.forChange() : caller.forRead());
  } catch (err) {
    if (err instanceof SessionEnded) refuse(401, 'unauthorized');
    if (err instanceof VerificationUnavailable) refuse(503, 'GitHub could not confirm your access; try again shortly');
    throw err;
  }
}

/** Only the holder of the host's `FRONT_DOOR_TOKEN`. */
export function requireMachine(c: Context<ApiEnv>): void {
  if (c.get('caller').kind !== 'machine') refuse(403, 'this needs the factory host\'s operator token');
}

/** The machine token, or a user who is a factory admin. */
export async function requireFactoryAdmin(c: Context<ApiEnv>): Promise<View> {
  const view = await viewFor(c);
  if (!view.factoryAdmin) refuse(403, 'only a factory admin may do this');
  return view;
}

/**
 * An admin of the org, as GitHub reports it: an owner of the organization, or the
 * personal account itself. Returns the caller's membership, which is null when a
 * factory admin acts on an org they do not belong to.
 */
export async function requireOrgAdmin(c: Context<ApiEnv>, orgId: string): Promise<OrgMembership | null> {
  const membership = await requireOrgMember(c, orgId);
  if (membership === null || membership.role === 'admin' || c.get('caller').factoryAdmin) return membership;
  return refuse(403, `only an admin of ${membership.login} may do this`);
}

/**
 * Somebody GitHub says belongs to the org, not one who was only given access to
 * some of its repos. Null as for {@link requireOrgAdmin}.
 */
export async function requireOrgMember(c: Context<ApiEnv>, orgId: string): Promise<OrgMembership | null> {
  const view = await viewFor(c);
  const membership = view.orgs.find((o) => o.id === orgId) ?? null;
  if (view.factoryAdmin) return membership;
  if (membership === null) return refuse(404, `no org ${orgId}`);
  if (membership.role === 'collaborator') refuse(403, `only members of ${membership.login} may do this, and you are an outside collaborator`);
  return membership;
}

/** Whether the caller may be told what an org spends: its members and factory admins, not a collaborator on one of its repos. */
export async function seesSpend(c: Context<ApiEnv>, orgId: string): Promise<boolean> {
  const view = await viewFor(c);
  return view.factoryAdmin || view.orgs.some((o) => o.id === orgId && o.role !== 'collaborator');
}

/**
 * At least `need` on a repo that an active installation covers. Returns the
 * caller's own grant, which is null when a factory admin has none.
 */
export async function requireRepoPermission(c: Context<ApiEnv>, repo: string, need: RepoPermission): Promise<RepoGrant | null> {
  const view = await viewFor(c);
  const grant = view.grantOn(repo);
  if (view.factoryAdmin) return grant;
  if (grant === null) return refuse(404, `no repo ${repo}`);
  if (RANK[grant.permission] < RANK[need]) refuse(403, `you need ${need} access to ${grant.repo} on GitHub`);
  return grant;
}

/**
 * Someone who may put a repo to work: an admin of the repo, and of the org whose
 * model key its jobs will spend. Returns the caller's grant, as for
 * {@link requireRepoPermission}.
 */
export async function requireRepoOwner(c: Context<ApiEnv>, repo: string): Promise<RepoGrant | null> {
  const grant = await requireRepoPermission(c, repo, 'admin');
  if (grant !== null) await requireOrgAdmin(c, grant.orgId);
  return grant;
}

/**
 * At least `need` on a repo in the registry. A name can pass from one repo to
 * another, so a registration of any other than the one the caller reaches by that
 * name is not theirs to see.
 */
export async function requireRegisteredRepo(c: Context<ApiEnv>, registry: RepoRegistry, slug: string, need: RepoPermission): Promise<RegisteredRepo> {
  const grant = await requireRepoPermission(c, slug, need);
  const repo = await registry.find(slug);
  const theirs = c.get('caller').factoryAdmin || (grant?.orgId === repo?.orgId && grant?.repoId === repo?.githubId);
  return repo !== null && theirs ? repo : refuse(404, `${slug} is not enabled`);
}

/** A job the caller may see. */
export async function requireVisibleJob(c: Context<ApiEnv>, model: ReadModel, jobId: string): Promise<JobView> {
  return visibleJob(await viewFor(c), model, jobId);
}

/** A job the caller may see and, by writing to its repo, steer. */
export async function requireSteerableJob(c: Context<ApiEnv>, model: ReadModel, jobId: string): Promise<JobView> {
  const view = await viewFor(c);
  // A job queued through another replica may not be here yet. A hidden job takes
  // the same path as a missing one, so the time taken does not tell them apart.
  const known = model.job(jobId);
  if (known === undefined || !view.seesJob(known)) await model.sync();
  const job = visibleJob(view, model, jobId);
  requireWrite(view, job.queue === null ? null : view.grantFor(job.queue));
  return job;
}

function requireWrite(view: View, grant: RepoGrant | null): void {
  if (!view.factoryAdmin && RANK[grant?.permission ?? 'read'] < RANK.write) refuse(403, 'you need write access to this repo on GitHub');
}

function visibleJob(view: View, model: ReadModel, jobId: string): JobView {
  const job = model.job(jobId);
  return job !== undefined && view.seesJob(job) ? job : refuse(404, `no job ${jobId}`);
}

/** A proposal belongs to a repo and an org as a job does, and one that belongs to none is the operator's. */
function proposalGrant(view: View, { proposal: { repoId, orgId } }: ProposalRecord): RepoGrant | null {
  return view.grantFor({ repoId: repoId ?? null, orgId: orgId ?? null });
}

/** A proposal the caller may see. */
export async function requireVisibleProposal(c: Context<ApiEnv>, proposals: PgProposalQueue, id: string): Promise<ProposalRecord> {
  const view = await viewFor(c);
  const record = await proposals.get(id);
  return record !== null && (view.factoryAdmin || proposalGrant(view, record) !== null) ? record : refuse(404, `no proposal ${id}`);
}

/** A proposal the caller may see and, by writing to its repo, accept or reject. */
export async function requireDecidableProposal(c: Context<ApiEnv>, proposals: PgProposalQueue, id: string): Promise<ProposalRecord> {
  const record = await requireVisibleProposal(c, proposals, id);
  const view = await viewFor(c);
  requireWrite(view, proposalGrant(view, record));
  return record;
}
