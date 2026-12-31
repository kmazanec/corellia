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
import type { JobRecord } from '../factory.js';
import type { JobView } from '../read-model/job-view.js';
import type { RegisteredRepo } from '../settings/repo-registry.js';

/** What belongs to a repo and an org: a job, a proposal, a registration. */
type Owned = Pick<JobRecord, 'repoId' | 'orgId'>;

export interface View {
  /** The factory's operator: sees every job and every org. */
  readonly factoryAdmin: boolean;
  /** The caller's GitHub orgs that installed the App. Empty for the machine. */
  readonly orgs: readonly OrgMembership[];
  /** Every repo the caller can reach on GitHub that an active installation covers. Empty for the machine. */
  readonly grants: readonly RepoGrant[];
  /** The caller's own GitHub permission on the repo now called `repo`, when an active installation covers it. */
  grantOn(repo: string): RepoGrant | null;
  /** The same on the repo something belongs to, whatever that repo is called now. Null too when another org covers it. */
  grantFor(owned: Owned): RepoGrant | null;
  /** Whether the caller may see anything about `repo`. */
  seesRepo(repo: string): boolean;
  /** Whether the caller may see how `repo` is registered, including that it is. */
  seesRegistration(repo: Pick<RegisteredRepo, 'githubId' | 'orgId'>): boolean;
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
  grantFor: () => null,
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
  const grants = [...access.repos.values()];
  const byId = new Map(grants.map((g) => [g.repoId, g]));
  const grantOn = (repo: string): RepoGrant | null => access.repos.get(repoKey(repo)) ?? null;
  /**
   * The repo is GitHub's id, because a name can pass to another repo, and the org
   * must be the one the thing was made for, because a repo can pass to another
   * org. What names no org, or no repo by id, is the operator's alone.
   */
  const grantFor = ({ repoId, orgId }: Owned): RepoGrant | null => {
    const grant = repoId === null ? undefined : byId.get(repoId);
    return grant !== undefined && grant.orgId === orgId ? grant : null;
  };
  return {
    factoryAdmin,
    orgs: access.orgs,
    grants,
    grantOn,
    grantFor,
    seesRepo: (repo) => factoryAdmin || grantOn(repo) !== null,
    seesRegistration: ({ githubId, orgId }) => factoryAdmin || grantFor({ repoId: githubId, orgId }) !== null,
    seesJob: ({ queue }) => factoryAdmin || (queue !== null && grantFor(queue) !== null),
    signature: factoryAdmin ? '*' : grants.map((g) => `${g.orgId}:${g.repoId}:${repoKey(g.repo)}`).sort().join('\n'),
  };
}
