/**
 * The repos the factory may act on by itself: registered, `ready`, and still
 * under the account that installed the App.
 *
 * The owner in the slug must be that account's current name. A name GitHub has
 * passed to somebody else would otherwise let a stranger's repo speak for this one.
 */

import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { corelliaOrgs, corelliaRepos } from '../db/schema.js';
import type { RepoRef, RepoSettings } from '../factory.js';
import { parseRepoSlug } from '../identity/repo-slug.js';

export interface ReadyRepo extends RepoRef, Pick<RepoSettings, 'defaultBranch' | 'ceilingUsd' | 'declaredScripts' | 'declaredCaptures'> {
  orgId: string;
  installationId: number;
}

type Db = Pick<NodePgDatabase, 'select'>;

export function readyRepos(db: Db): Promise<ReadyRepo[]> {
  return select(db);
}

/** The ready repo `slug` names, in whatever case, as it is registered; null when there is none. */
export async function readyRepo(db: Db, slug: string): Promise<ReadyRepo | null> {
  const [found] = await select(db, sql`lower(${corelliaRepos.slug}) = lower(${slug})`);
  return found ?? null;
}

async function select(db: Db, where?: SQL): Promise<ReadyRepo[]> {
  const rows = await db
    .select({
      repo: corelliaRepos.slug,
      orgId: corelliaRepos.orgId,
      installationId: corelliaOrgs.installationId,
      defaultBranch: corelliaRepos.defaultBranch,
      ceilingUsd: corelliaRepos.ceilingUsd,
      declaredScripts: corelliaRepos.declaredScripts,
      declaredCaptures: corelliaRepos.declaredCaptures,
    })
    .from(corelliaRepos)
    .innerJoin(corelliaOrgs, eq(corelliaOrgs.id, corelliaRepos.orgId))
    .where(
      and(
        eq(corelliaRepos.status, 'ready'),
        eq(corelliaOrgs.status, 'active'),
        sql`lower(split_part(${corelliaRepos.slug}, '/', 1)) = lower(${corelliaOrgs.login})`,
        where,
      ),
    )
    .orderBy(corelliaRepos.slug);
  // The slug goes into GitHub API paths.
  return rows.filter((r) => parseRepoSlug(r.repo) !== null);
}
