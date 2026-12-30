/**
 * Moving what is recorded under a repo's name when the name changes.
 *
 * Jobs, envelopes, and the registry all name a repo by its slug, so a rename on
 * GitHub moves all three together. Jobs are locked before envelopes, the order a
 * worker's finish takes them in.
 */

import { and, eq, exists, not, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { corelliaEnvelope, corelliaJobs, corelliaRepos } from '../db/schema.js';
import type { Db } from '../identity/org-records.js';

export interface Rename {
  githubId: string;
  from: string;
  to: string;
}

/** Two passes, through names no repo can have, so repos that traded names never collide. */
export async function renameRepos(tx: Db, orgId: string, renames: readonly Rename[]): Promise<void> {
  const between = (githubId: string): string => `renaming:${githubId}`;
  for (const { githubId, from } of renames) await move(tx, orgId, from, between(githubId));
  for (const { githubId, to } of renames) {
    await vacateName(tx, to, githubId);
    await move(tx, orgId, between(githubId), to);
  }
}

/**
 * Forget whatever repo other than `githubId` is still registered as `slug`.
 * GitHub gives a name to one repo at a time, so that registration is out of date.
 */
export async function vacateName(tx: Db, slug: string, githubId: string): Promise<void> {
  const stale = await tx
    .delete(corelliaRepos)
    .where(and(eq(sql`lower(${corelliaRepos.slug})`, slug.toLowerCase()), sql`${corelliaRepos.githubId} IS DISTINCT FROM ${githubId}`))
    .returning({ slug: corelliaRepos.slug });
  for (const { slug: name } of stale) await tx.delete(corelliaEnvelope).where(eq(corelliaEnvelope.repo, name));
}

async function move(tx: Db, orgId: string, from: string, to: string): Promise<void> {
  await tx.update(corelliaJobs).set({ repo: to }).where(and(eq(corelliaJobs.repo, from), eq(corelliaJobs.orgId, orgId)));
  await moveEnvelope(tx, from, to);
  await tx.update(corelliaRepos).set({ slug: to }).where(eq(corelliaRepos.slug, from));
}

/** An envelope the operator already set for the new name stands, and the old one is dropped. */
async function moveEnvelope(tx: Db, from: string, to: string): Promise<void> {
  const already = alias(corelliaEnvelope, 'already');
  const taken = exists(tx.select({ repo: already.repo }).from(already).where(eq(already.repo, to)));
  await tx.update(corelliaEnvelope).set({ repo: to }).where(and(eq(corelliaEnvelope.repo, from), not(taken)));
  await tx.delete(corelliaEnvelope).where(eq(corelliaEnvelope.repo, from));
}
