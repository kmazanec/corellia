/**
 * The repos the factory works on (ADR-054).
 *
 * Installing the App on a repo only makes it reachable. It takes jobs once an
 * admin enables it here, and stops when an admin disables it or GitHub says the
 * installation no longer covers it. Losing access is final until an admin
 * enables the repo again; nothing GitHub sends can enable one.
 *
 * A repo is known by GitHub's id, so a rename moves its registration and jobs, and
 * a new repo that takes over an old name inherits neither. Each change of standing
 * is committed together with its `repo-status-changed` event.
 */

import { and, eq, ne, notInArray, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaOrgs, corelliaRepos } from '../db/schema.js';
import {
  appendEvent,
  readRepoSettings,
  removeRepo,
  validateDeclaredCaptures,
  type DeclaredCaptures,
  type DeclaredScripts,
  type FactoryEvent,
  type RepoRemoval,
  type RepoSettings,
} from '../factory.js';
import type { Db } from '../identity/org-records.js';
import { parseRepoSlug, repoKey } from '../identity/repo-slug.js';
import type { GitHubRepos, RepoFacts } from './github-repos.js';
import { renameRepos, takeName } from './repo-names.js';

export type RegisteredRepo = typeof corelliaRepos.$inferSelect;

/** What a repo's admin may set. A member left out stays as it is. */
export interface RepoSettingsChange {
  /** The branch work starts from; null follows the default branch GitHub reports. */
  defaultBranch?: string | null;
  /** The most one job may spend, in dollars; null for the factory's default. */
  ceilingUsd?: number | null;
  /** Replaces the whole set. */
  declaredScripts?: DeclaredScripts;
  /** Replaces the whole set. */
  declaredCaptures?: DeclaredCaptures;
  /** Whether the factory answers reviews and failing checks on the pull requests it opens here (ADR-066). */
  followPullRequests?: boolean;
}

export type ConfigureResult = { repo: RegisteredRepo } | { problem: string };

/** The goal id registry events carry, since they concern no goal. */
const REGISTRY_ACTOR_ID = 'repo-registry';
/** The advisory-lock key that puts registry changes in single file (arbitrary, fixed). */
const REGISTRY_LOCK = 0x636f7234;
/** Times GitHub is read again because a repo changed here meanwhile, before leaving it to the next sync. */
const MAX_SWEEPS = 3;
/** Who took a repo away when no person here did. */
const GITHUB = 'GitHub';

type RepoStatusEvent = Extract<FactoryEvent, { type: 'repo-status-changed' }>['status'];
type Announce = (repo: string, status: RepoStatusEvent, actor: string) => Promise<void>;

export class RepoRegistry {
  readonly #pool: pg.Pool;
  readonly #db: NodePgDatabase;
  readonly #github: GitHubRepos;
  readonly #now: () => number;

  constructor(deps: { pool: pg.Pool; github: GitHubRepos; now: () => number }) {
    this.#pool = deps.pool;
    this.#db = drizzle(deps.pool);
    this.#github = deps.github;
    this.#now = deps.now;
  }

  list(): Promise<RegisteredRepo[]> {
    return this.#db.select().from(corelliaRepos).orderBy(corelliaRepos.slug);
  }

  async find(slug: string): Promise<RegisteredRepo | null> {
    return (await this.list()).find((r) => repoKey(r.slug) === repoKey(slug)) ?? null;
  }

  /** What a job on `repo` runs under, or null when it is not registered. */
  settings(repo: string): Promise<RepoSettings | null> {
    return readRepoSettings(this.#pool, repo);
  }

  /**
   * Start taking jobs for an org's repo. One enabled before keeps its settings.
   * Null when the org's installation does not cover a repo of that name.
   */
  async enable(org: { id: string; installationId: number }, repo: string, actor: string): Promise<RegisteredRepo | null> {
    const slug = parseRepoSlug(repo);
    const facts = slug === null ? null : await this.#github.byName(org.installationId, slug.name);
    // GitHub may answer for a repo's old name; permission was checked for this one.
    if (facts === null || repoKey(facts.slug) !== repoKey(repo)) return null;
    // Whichever repo held this name before is moved to its new one, not forgotten.
    const holder = await this.find(facts.slug);
    if (holder !== null && holder.githubId !== facts.githubId) await this.sync(holder.orgId);

    return this.#change(async (tx, announce) => {
      const [known] = await tx.select().from(corelliaRepos).where(eq(corelliaRepos.githubId, facts.githubId)).for('update');
      const now = this.#now();
      const standing = { status: 'ready' as const, enabledBy: actor, lastError: null, lastSyncedAt: now, updatedAt: now };
      if (known === undefined || known.orgId !== org.id) {
        // A repo that moved to another org starts over: its settings were another admin's.
        if (known !== undefined) await tx.delete(corelliaRepos).where(eq(corelliaRepos.githubId, facts.githubId));
        await takeName(tx, facts, now);
        await tx.insert(corelliaRepos).values({ ...standing, ...described(facts), slug: facts.slug, githubId: facts.githubId, orgId: org.id, createdAt: now });
      } else {
        await adoptAll(tx, [{ row: known, found: facts }], now);
        await tx.update(corelliaRepos).set(standing).where(eq(corelliaRepos.githubId, facts.githubId));
      }
      if (known?.status !== 'ready' || known.orgId !== org.id) await announce(facts.slug, 'enabled', actor);
      const [repo] = await tx.select().from(corelliaRepos).where(eq(corelliaRepos.githubId, facts.githubId));
      return repo!;
    });
  }

  /** Stop taking jobs. Jobs already running finish; queued ones wait until the repo is enabled again. */
  async disable(slug: string, actor: string): Promise<RegisteredRepo | null> {
    return this.#change(async (tx, announce) => {
      const [disabled] = await tx
        .update(corelliaRepos)
        .set({ status: 'disabled', updatedAt: this.#now() })
        .where(and(eq(corelliaRepos.slug, slug), notInArray(corelliaRepos.status, ['disabled', 'revoked'])))
        .returning();
      if (disabled !== undefined) await announce(slug, 'disabled', actor);
      const [repo] = disabled !== undefined ? [disabled] : await tx.select().from(corelliaRepos).where(eq(corelliaRepos.slug, slug));
      return repo ?? null;
    });
  }

  /**
   * Forget a repo: its registration and its improvement envelope. Its jobs and the
   * log stay. `repo` is the registration that was read, so one that has since
   * passed to another repo or org under the same name is not touched. A repo that
   * was still taking jobs is announced as disabled, which is what it now is to
   * whoever follows the log.
   */
  async remove(repo: RegisteredRepo, actor: string): Promise<RepoRemoval> {
    return this.#change(async (_tx, announce, client) => {
      const removal = await removeRepo(client, repo, actor, this.#now());
      if (removal.outcome === 'removed' && !['disabled', 'revoked'].includes(removal.status)) await announce(repo.slug, 'disabled', actor);
      return removal;
    });
  }

  /** Change a repo's settings, or say what is wrong with them taken together. Null when it is not registered. */
  async configure(slug: string, change: RepoSettingsChange, actor: string): Promise<ConfigureResult | null> {
    return this.#change(async (tx) => {
      const [current] = await tx.select().from(corelliaRepos).where(eq(corelliaRepos.slug, slug)).for('update');
      if (current === undefined) return null;
      const declaredScripts = change.declaredScripts ?? current.declaredScripts;
      const declaredCaptures = change.declaredCaptures ?? current.declaredCaptures;
      const problem = validateDeclaredCaptures(declaredCaptures, new Set(Object.keys(declaredScripts)));
      if (problem !== null) return { problem };

      const now = this.#now();
      const branch =
        change.defaultBranch === undefined
          ? {}
          : { defaultBranchPinned: change.defaultBranch !== null, defaultBranch: change.defaultBranch ?? current.defaultBranch };
      const [repo] = await tx
        .update(corelliaRepos)
        .set({
          declaredScripts,
          declaredCaptures,
          ...branch,
          ...(change.ceilingUsd === undefined ? {} : { ceilingUsd: change.ceilingUsd }),
          ...(change.followPullRequests === undefined ? {} : { followPullRequests: change.followPullRequests }),
          configuredBy: actor,
          configuredAt: now,
          updatedAt: now,
        })
        .where(eq(corelliaRepos.slug, slug))
        .returning();
      return { repo: repo! };
    });
  }

  /** Bring one org's repos up to date with GitHub: names, default branches, and which are still covered. */
  async sync(orgId: string): Promise<void> {
    for (let sweep = 0; sweep < MAX_SWEEPS; sweep++) {
      const readAt = this.#now();
      if (await this.#record(orgId, await this.#askAbout(orgId), readAt)) return;
    }
  }

  /** {@link sync} for every org with a repo here. One org's failure does not stop the others. */
  async syncAll(): Promise<void> {
    const orgs = new Set((await this.list()).map((r) => r.orgId));
    const failures: unknown[] = [];
    for (const orgId of orgs) await this.sync(orgId).catch((err: unknown) => failures.push(err));
    if (failures.length > 0) throw failures[0];
  }

  /** What GitHub says of each of the org's repos, by its id: null for one the installation no longer covers. */
  async #askAbout(orgId: string): Promise<Map<string, RepoFacts | null>> {
    const [org] = await this.#db.select().from(corelliaOrgs).where(eq(corelliaOrgs.id, orgId));
    const facts = new Map<string, RepoFacts | null>();
    for (const { githubId } of await keptCurrent(this.#db, orgId)) {
      facts.set(githubId, org?.status === 'active' ? await this.#github.byId(org.installationId, githubId) : null);
    }
    return facts;
  }

  /**
   * Apply what GitHub said as of `readAt`. False, with nothing changed, when any of
   * the org's repos has changed here since: the answers may be about how things were.
   */
  #record(orgId: string, facts: ReadonlyMap<string, RepoFacts | null>, readAt: number): Promise<boolean> {
    return this.#change(async (tx, announce) => {
      const rows = await keptCurrent(tx, orgId);
      if (rows.some((row) => !facts.has(row.githubId) || row.updatedAt > readAt || (row.lastSyncedAt ?? 0) > readAt)) return false;
      const covered = rows.flatMap((row) => {
        const found = facts.get(row.githubId);
        return found ? [{ row, found }] : [];
      });
      await adoptAll(tx, covered, this.#now());
      for (const { row } of covered) await tx.update(corelliaRepos).set({ lastSyncedAt: readAt }).where(eq(corelliaRepos.githubId, row.githubId));
      for (const { githubId, slug, status } of rows) {
        if (facts.get(githubId) || status === 'disabled') continue;
        await tx.update(corelliaRepos).set({ status: 'revoked', updatedAt: this.#now() }).where(eq(corelliaRepos.githubId, githubId));
        await announce(slug, 'revoked', GITHUB);
      }
      return true;
    });
  }

  /** Run `work` alone among registry changes, in a transaction that also carries the events it announces. */
  async #change<T>(work: (tx: Db, announce: Announce, client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    try {
      const announce: Announce = (repo, status, actor) =>
        appendEvent(client, { type: 'repo-status-changed', at: this.#now(), goalId: REGISTRY_ACTOR_ID, repo, status, actor });
      return await drizzle(client).transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${REGISTRY_LOCK})`);
        return work(tx, announce, client);
      });
    } finally {
      client.release();
    }
  }
}

/** The org's repos that follow GitHub. A revoked one does not: only an admin brings it back. */
async function keptCurrent(db: Db, orgId: string): Promise<(RegisteredRepo & { githubId: string })[]> {
  const rows = await db.select().from(corelliaRepos).where(and(eq(corelliaRepos.orgId, orgId), ne(corelliaRepos.status, 'revoked')));
  return rows.flatMap((row) => (row.githubId === null ? [] : [{ ...row, githubId: row.githubId }]));
}

const described = (facts: RepoFacts) => ({ defaultBranch: facts.defaultBranch, stack: { language: facts.language } });

/** Take GitHub's current names and descriptions for repos already registered. */
async function adoptAll(tx: Db, repos: readonly { row: RegisteredRepo; found: RepoFacts }[], now: number): Promise<void> {
  const renames = repos.filter(({ row, found }) => row.slug !== found.slug);
  await renameRepos(tx, renames.map(({ row, found: { githubId, slug } }) => ({ githubId, from: row.slug, slug })), now);
  for (const { row, found } of repos) {
    const { defaultBranch, stack } = described(found);
    await tx
      .update(corelliaRepos)
      .set({ stack, ...(row.defaultBranchPinned ? {} : { defaultBranch }) })
      .where(eq(corelliaRepos.githubId, found.githubId));
  }
}
