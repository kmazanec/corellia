/**
 * Who is making a request, and what they may see.
 *
 * Two kinds of caller exist. The machine holds the host's `FRONT_DOOR_TOKEN` and
 * acts as the factory's admin. A user is signed in with GitHub, and everything
 * they may see or do comes from what GitHub last confirmed about them.
 *
 * A {@link View} is what one caller may see at one moment. Every list, count, and
 * stream goes through one, so hiding a job is a property of the view and not of
 * the route that happens to serve it.
 */

import type { AccessDirectory, OrgMembership, RepoGrant, UserAccess } from '../identity/access-directory.js';
import { repoKey } from '../identity/repo-slug.js';
import { SessionEnded, type Session, type Sessions } from '../identity/sessions.js';
import type { JobView } from '../read-model/job-view.js';
import type { RegisteredRepo } from '../settings/repo-registry.js';

export interface View {
  /** The factory's operator: sees every job and every org. */
  readonly factoryAdmin: boolean;
  /** The caller's GitHub orgs that installed the App. Empty for the machine. */
  readonly orgs: readonly OrgMembership[];
  /** Every repo the caller can reach on GitHub that an active installation covers. Empty for the machine. */
  readonly grants: readonly RepoGrant[];
  /** The caller's own GitHub permission on `repo`, when an active installation covers it. */
  grantOn(repo: string): RepoGrant | null;
  /** Whether the caller may see anything about `repo`. */
  seesRepo(repo: string): boolean;
  /** Whether the caller may see how `repo` is registered, including that it is. */
  seesRegistration(repo: Pick<RegisteredRepo, 'slug' | 'orgId'>): boolean;
  /** Whether the caller may see anything about `job`, including that it exists. */
  seesJob(job: JobView): boolean;
  /** Equal for two views that show the same repos. */
  readonly signature: string;
}

export interface Caller {
  readonly kind: 'machine' | 'user';
  readonly user: { id: string; login: string } | null;
  readonly factoryAdmin: boolean;
  /** What the caller may look at. Confirms the session is still live each time it is asked. */
  forRead(): Promise<View>;
  /** What the caller may change, confirmed with GitHub within the mutation window. */
  forChange(): Promise<View>;
}

const EVERYTHING: View = {
  factoryAdmin: true,
  orgs: [],
  grants: [],
  grantOn: () => null,
  seesRepo: () => true,
  seesRegistration: () => true,
  seesJob: () => true,
  signature: '*',
};

/** The holder of `FRONT_DOOR_TOKEN`. */
export const MACHINE: Caller = {
  kind: 'machine',
  user: null,
  factoryAdmin: true,
  forRead: async () => EVERYTHING,
  forChange: async () => EVERYTHING,
};

export class SignedInUser implements Caller {
  readonly kind = 'user';
  readonly user: { id: string; login: string };
  readonly factoryAdmin: boolean;
  readonly #sessionId: string;
  readonly #sessions: Sessions;
  readonly #access: AccessDirectory;

  constructor(session: Session, deps: { sessions: Sessions; access: AccessDirectory }) {
    this.user = { id: session.user.id, login: session.user.login };
    this.factoryAdmin = session.user.factoryAdmin;
    this.#sessionId = session.id;
    this.#sessions = deps.sessions;
    this.#access = deps.access;
  }

  async forRead(): Promise<View> {
    const session = await this.#live();
    return viewOf(await this.#access.forRead(session), session.user.factoryAdmin);
  }

  async forChange(): Promise<View> {
    const session = await this.#live();
    return viewOf(await this.#access.forChange(session), session.user.factoryAdmin);
  }

  async #live(): Promise<Session> {
    const session = await this.#sessions.resume(this.#sessionId);
    if (session === null) throw new SessionEnded();
    return session;
  }
}

function viewOf(access: UserAccess, factoryAdmin: boolean): View {
  const grantOn = (repo: string): RepoGrant | null => access.repos.get(repoKey(repo)) ?? null;
  return {
    factoryAdmin,
    orgs: access.orgs,
    grants: [...access.repos.values()],
    grantOn,
    seesRepo: (repo) => factoryAdmin || grantOn(repo) !== null,
    seesRegistration: ({ slug, orgId }) => factoryAdmin || grantOn(slug)?.orgId === orgId,
    seesJob: (job) => factoryAdmin || ownsJob(job, grantOn),
    signature: factoryAdmin ? '*' : [...access.repos.values()].map((r) => `${r.orgId}:${repoKey(r.repo)}`).sort().join('\n'),
  };
}

/**
 * A job is a user's to see when they can read its repo and the org that covers
 * the repo is the org the job was run for. The second half matters because a
 * repo's name can pass to another account; the org id is GitHub's own and cannot.
 * A job that belongs to no org is the operator's alone.
 */
function ownsJob(job: JobView, grantOn: (repo: string) => RepoGrant | null): boolean {
  if (job.queue === null || job.queue.orgId === null) return false;
  return grantOn(job.queue.repo)?.orgId === job.queue.orgId;
}
