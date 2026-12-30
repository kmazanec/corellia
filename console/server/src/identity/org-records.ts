/**
 * Writes to `corellia_orgs`: one row per GitHub account the App is installed on.
 *
 * `updated_at` orders these writes. Each caller passes the moment it began
 * reading GitHub, and a read that began before the row last changed never
 * overwrites it: a slow read cannot undo an uninstall that arrived meanwhile.
 */

import { and, eq, lte, ne, notInArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { corelliaGithubApp, corelliaOrgs, type OrgStatus } from '../db/schema.js';
import type { Installation } from './github-access.js';

export type Db = Pick<NodePgDatabase, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

/**
 * Record what GitHub said about an installation, as of `readAt`.
 *
 * An org new to the factory may not spend the operator's model key, unless it is
 * the operator's own: the account that owns the App. Only the first sight of an
 * org decides this, so a factory admin's later choice is never undone.
 */
export async function recordInstallation(db: Db, installation: Installation, readAt: number): Promise<void> {
  const status: OrgStatus = installation.suspended ? 'suspended' : 'active';
  const facts = {
    login: installation.login,
    accountType: installation.accountType,
    installationId: installation.installationId,
    status,
    updatedAt: readAt,
  };
  await db
    .insert(corelliaOrgs)
    .values({ id: installation.orgId, createdAt: readAt, houseKeyAllowed: ownsTheApp(installation.orgId), ...facts })
    .onConflictDoUpdate({
      target: corelliaOrgs.id,
      set: facts,
      setWhere: sql`${corelliaOrgs.updatedAt} <= ${readAt} AND (${corelliaOrgs.login}, ${corelliaOrgs.accountType}, ${corelliaOrgs.installationId}, ${corelliaOrgs.status})
        IS DISTINCT FROM (${facts.login}, ${facts.accountType}, ${facts.installationId}::bigint, ${facts.status})`,
    });
}

const ownsTheApp = (orgId: string) => sql<boolean>`EXISTS (SELECT 1 FROM ${corelliaGithubApp} WHERE ${corelliaGithubApp.ownerId} = ${orgId})`;

/** Set the standing of the org behind one installation. */
export async function setInstallationStatus(db: Db, installationId: number, status: OrgStatus, at: number): Promise<void> {
  await db
    .update(corelliaOrgs)
    .set({ status, updatedAt: at })
    .where(and(eq(corelliaOrgs.installationId, installationId), ne(corelliaOrgs.status, status)));
}

/** Mark every org whose installation GitHub no longer lists. `readAt` is when the listing began. */
export async function markMissingUninstalled(db: Db, listed: readonly number[], readAt: number): Promise<void> {
  await db
    .update(corelliaOrgs)
    .set({ status: 'uninstalled', updatedAt: readAt })
    .where(
      and(
        ne(corelliaOrgs.status, 'uninstalled'),
        lte(corelliaOrgs.updatedAt, readAt),
        ...(listed.length > 0 ? [notInArray(corelliaOrgs.installationId, [...listed])] : []),
      ),
    );
}
