/**
 * Who may reach what, as verified caches of GitHub facts.
 *
 * GitHub is the only authority. One sweep reads everything a user can reach
 * through the App and replaces what was stored for them, stamped with the moment
 * the sweep began. The stamp bounds how the copy may be used:
 *
 * - a change (commission, answer, cancel) needs one under five minutes old;
 * - a read may use one up to an hour old, and one over five minutes old is
 *   replaced in the background;
 * - past its window, or with GitHub unreachable, the copy grants nothing.
 *
 * Webhooks only ever expire a stamp, so the next use asks GitHub again. They
 * never add access.
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { corelliaMemberships, corelliaOrgs, corelliaRepoAccess, corelliaUsers, type AccountType, type OrgRole, type OrgStatus, type RepoPermission } from '../db/schema.js';
import { GitHubApiError } from '../factory.js';
import { readAccess, type GitHubAccess, type GitHubUser } from './github-access.js';
import { recordInstallation, type Db } from './org-records.js';
import { repoKey } from './repo-slug.js';
import { SessionEnded, type Session, type Sessions } from './sessions.js';

const MUTATION_WINDOW_MS = 5 * 60_000;
const READ_WINDOW_MS = 60 * 60_000;

/** Sweeps repeated because an org changed underneath before giving up. */
const MAX_SWEEPS = 3;
const ROWS_PER_INSERT = 1000;

export interface OrgMembership {
  id: string;
  login: string;
  accountType: AccountType;
  status: OrgStatus;
  role: OrgRole;
}

/** One user's permission on one repo, and the org whose installation covers it. */
export interface RepoGrant {
  repo: string;
  /** GitHub's id for the repo, which its name can pass from. */
  repoId: string;
  orgId: string;
  permission: RepoPermission;
}

/** What a user could reach on GitHub at `verifiedAt`. Repos of orgs that are not active are left out. */
export interface UserAccess {
  verifiedAt: number;
  orgs: readonly OrgMembership[];
  repos: ReadonlyMap<string, RepoGrant>;
}

/** GitHub could not be asked, and what is stored is too old to stand on. */
export class VerificationUnavailable extends Error {
  constructor(cause: unknown) {
    super('GitHub could not confirm access', { cause });
    this.name = 'VerificationUnavailable';
  }
}

export class AccessDirectory {
  readonly #db: NodePgDatabase;
  readonly #sessions: Sessions;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #sweeping = new Map<string, Promise<void>>();
  /** When users with no org were last confirmed to have none: they have no row to stamp. */
  readonly #foundNothingAt = new Map<string, number>();

  constructor(deps: { db: NodePgDatabase; sessions: Sessions; fetchImpl: typeof fetch; now: () => number }) {
    this.#db = deps.db;
    this.#sessions = deps.sessions;
    this.#fetch = deps.fetchImpl;
    this.#now = deps.now;
  }

  /** Access good enough to show things with. */
  async forRead(session: Session): Promise<UserAccess> {
    const access = await this.#within(session, READ_WINDOW_MS);
    if (this.#now() - access.verifiedAt > MUTATION_WINDOW_MS) void this.#sweep(session).catch(() => {});
    return access;
  }

  /** Access good enough to change things with. */
  forChange(session: Session): Promise<UserAccess> {
    return this.#within(session, MUTATION_WINDOW_MS);
  }

  /** Make the next use of this user's access ask GitHub. */
  async expireUser(userId: string): Promise<void> {
    this.#foundNothingAt.delete(userId);
    await this.#db.update(corelliaMemberships).set({ verifiedAt: 0 }).where(eq(corelliaMemberships.userId, userId));
  }

  /** The same for everyone in an org, or for one of its members. */
  async expireOrg(orgId: string, userId?: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      // Stamping the org makes a sweep that is already reading GitHub start over.
      await tx.update(corelliaOrgs).set({ updatedAt: this.#now() }).where(eq(corelliaOrgs.id, orgId));
      await tx
        .update(corelliaMemberships)
        .set({ verifiedAt: 0 })
        .where(and(eq(corelliaMemberships.orgId, orgId), ...(userId === undefined ? [] : [eq(corelliaMemberships.userId, userId)])));
    });
  }

  async #within(session: Session, windowMs: number): Promise<UserAccess> {
    const fresh = (access: UserAccess): boolean => this.#now() - access.verifiedAt <= windowMs;
    const stored = await this.#load(session.user.id);
    if (fresh(stored)) return stored;
    await this.#sweep(session);
    const swept = await this.#load(session.user.id);
    if (!fresh(swept)) throw new VerificationUnavailable('access changed while it was being verified');
    return swept;
  }

  /** What is stored for the user, all of it from one sweep: the stamp on the orgs has to be true of the repos too. */
  async #load(userId: string): Promise<UserAccess> {
    const [orgs, repos] = await this.#db.transaction(async (tx) => [
      await tx
        .select({
          id: corelliaOrgs.id,
          login: corelliaOrgs.login,
          accountType: corelliaOrgs.accountType,
          status: corelliaOrgs.status,
          role: corelliaMemberships.role,
          verifiedAt: corelliaMemberships.verifiedAt,
        })
        .from(corelliaMemberships)
        .innerJoin(corelliaOrgs, eq(corelliaOrgs.id, corelliaMemberships.orgId))
        .where(eq(corelliaMemberships.userId, userId))
        .orderBy(corelliaOrgs.login),
      await tx
        .select({ repo: corelliaRepoAccess.repo, repoId: corelliaRepoAccess.repoId, orgId: corelliaRepoAccess.orgId, permission: corelliaRepoAccess.permission })
        .from(corelliaRepoAccess)
        .innerJoin(corelliaOrgs, eq(corelliaOrgs.id, corelliaRepoAccess.orgId))
        .where(and(eq(corelliaRepoAccess.userId, userId), eq(corelliaOrgs.status, 'active'))),
    ] as const, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    return {
      verifiedAt: orgs.length === 0 ? (this.#foundNothingAt.get(userId) ?? 0) : Math.min(...orgs.map((o) => o.verifiedAt)),
      orgs: orgs.map(({ verifiedAt: _stamp, ...org }) => org),
      repos: new Map(repos.map((r) => [repoKey(r.repo), r])),
    };
  }

  /**
   * Read GitHub for this user and store the result. Concurrent requests on one
   * session share a sweep; another session of the same user runs its own, since
   * its token may be good when this one's is not.
   */
  #sweep(session: Session): Promise<void> {
    const running = this.#sweeping.get(session.id);
    if (running) return running;
    const sweep = this.#readAndStore(session).finally(() => this.#sweeping.delete(session.id));
    this.#sweeping.set(session.id, sweep);
    return sweep;
  }

  async #readAndStore(session: Session): Promise<void> {
    for (let attempt = 1; attempt <= MAX_SWEEPS; attempt++) {
      const startedAt = this.#now();
      const found = await this.#ask(session);
      if (await this.#store(session.user, found, startedAt)) return;
    }
    throw new VerificationUnavailable('an org kept changing while access was being verified');
  }

  async #ask(session: Session): Promise<GitHubAccess> {
    const token = await this.#tokenFor(session);
    try {
      return await readAccess(session.user, token, this.#fetch);
    } catch (err) {
      if (!(err instanceof GitHubApiError && err.status === 401)) throw new VerificationUnavailable(err);
      // Refreshing a token kills the old one at once, so another request may have replaced this one mid-read.
      if ((await this.#tokenFor(session)) !== token) return this.#ask(session);
      // Otherwise GitHub no longer honours the current token: the user withdrew the App's authorization.
      await this.#sessions.close(session.id);
      throw new SessionEnded();
    }
  }

  async #tokenFor(session: Session): Promise<string> {
    try {
      return await this.#sessions.accessToken(session.id);
    } catch (err) {
      throw err instanceof SessionEnded ? err : new VerificationUnavailable(err);
    }
  }

  /** Replace the user's rows. False when an org changed after `startedAt`, so what was read may be out of date. */
  async #store(user: GitHubUser, found: GitHubAccess, startedAt: number): Promise<boolean> {
    const orgs = [...found.orgs].sort((a, b) => a.orgId.localeCompare(b.orgId));
    const stored = await this.#db.transaction(async (tx) => {
      await tx.select({ id: corelliaUsers.id }).from(corelliaUsers).where(eq(corelliaUsers.id, user.id)).for('update');
      if (await isNewerStored(tx, user.id, startedAt)) return true;
      if (await changedSince(tx, orgs.map((o) => o.orgId), startedAt)) return false;
      for (const org of orgs) await recordInstallation(tx, org, startedAt);
      await tx.delete(corelliaMemberships).where(eq(corelliaMemberships.userId, user.id));
      await tx.delete(corelliaRepoAccess).where(eq(corelliaRepoAccess.userId, user.id));
      const stamp = { userId: user.id, verifiedAt: startedAt };
      if (orgs.length > 0) await tx.insert(corelliaMemberships).values(orgs.map((o) => ({ ...stamp, orgId: o.orgId, role: o.role })));
      const repos = [...new Map(found.repos.map((r) => [repoKey(r.repo), r])).values()];
      for (let i = 0; i < repos.length; i += ROWS_PER_INSERT) {
        await tx.insert(corelliaRepoAccess).values(repos.slice(i, i + ROWS_PER_INSERT).map((r) => ({ ...stamp, ...r })));
      }
      return true;
    });
    if (stored && orgs.length === 0) this.#foundNothingAt.set(user.id, startedAt);
    return stored;
  }
}

/** Whether another replica has already stored a sweep that began later. */
async function isNewerStored(tx: Db, userId: string, startedAt: number): Promise<boolean> {
  const [row] = await tx
    .select({ newest: sql<string | null>`max(${corelliaMemberships.verifiedAt})` })
    .from(corelliaMemberships)
    .where(eq(corelliaMemberships.userId, userId));
  return Number(row?.newest ?? 0) > startedAt;
}

/** Locks the orgs' rows, in id order, and says whether any changed after `startedAt`. */
async function changedSince(tx: Db, orgIds: string[], startedAt: number): Promise<boolean> {
  if (orgIds.length === 0) return false;
  const rows = await tx
    .select({ updatedAt: corelliaOrgs.updatedAt })
    .from(corelliaOrgs)
    .where(inArray(corelliaOrgs.id, orgIds))
    .orderBy(corelliaOrgs.id)
    .for('update');
  return rows.some((r) => r.updatedAt > startedAt);
}
