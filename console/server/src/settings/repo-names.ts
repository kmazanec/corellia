/**
 * What happens to the things recorded under a repo's name when the name changes.
 *
 * Jobs, envelopes, and the registry all name a repo by its slug, so a rename on
 * GitHub moves all three together. A name can also pass to another repo. Then the
 * jobs of the one that had it must not run on the one that has it, and end here,
 * in the transaction that gives the name away. Jobs are locked before envelopes,
 * the order a worker's finish takes them in.
 */

import { and, eq, exists, inArray, isNotNull, ne, not, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { corelliaEnvelope, corelliaJobs, corelliaRepos } from '../db/schema.js';
import type { Db } from '../identity/org-records.js';

/** The repo GitHub knows by an id, and what it is now called. */
export interface Named {
  githubId: string;
  slug: string;
}

export interface Rename extends Named {
  from: string;
}

/** Two passes, through names no repo can have, so repos that traded names never collide. */
export async function renameRepos(tx: Db, renames: readonly Rename[], now: number): Promise<void> {
  const between = (githubId: string): string => `renaming:${githubId}`;
  await renameJobs(tx, renames, now);
  for (const { githubId, from } of renames) await move(tx, from, between(githubId));
  for (const { githubId, slug } of renames) {
    await forgetHolder(tx, { githubId, slug });
    await move(tx, between(githubId), slug);
  }
}

/** Make a name free for the repo that now has it, before that repo is registered. */
export async function takeName(tx: Db, repo: Named, now: number): Promise<void> {
  await renameJobs(tx, [repo], now);
  await forgetHolder(tx, repo);
}

/** Every repo's jobs follow it before any name is cleared of others, so repos that traded names keep theirs. */
async function renameJobs(tx: Db, repos: readonly Named[], now: number): Promise<void> {
  const { repo, repoId } = corelliaJobs;
  for (const { githubId, slug } of repos) await tx.update(corelliaJobs).set({ repo: slug }).where(and(eq(repoId, githubId), ne(repo, slug)));
  for (const named of repos) await endOthersJobs(tx, named, now);
}

/**
 * End the waiting jobs of whatever other repo had this name. An operator's job
 * that was queued without a repo's id is for whichever repo has the name.
 */
async function endOthersJobs(tx: Db, { githubId, slug }: Named, now: number): Promise<void> {
  const { id, repo, repoId, orgId, state } = corelliaJobs;
  const ended = await tx
    .update(corelliaJobs)
    .set({
      state: 'blocked',
      detail: `${slug} is now another repo on GitHub than the one this job was for. If the work is still wanted, commission it on that repo under the name it has now.`,
      brief: null,
      answer: null,
      answeredBy: null,
      affinityWorkerId: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(sql`lower(${repo})`, slug.toLowerCase()),
        inArray(state, ['queued', 'parked']),
        sql`${repoId} IS DISTINCT FROM ${githubId}`,
        or(isNotNull(repoId), isNotNull(orgId)),
      ),
    )
    .returning({ id });
  for (const job of ended) await tx.execute(sql`SELECT pg_notify('corellia_jobs', ${job.id})`);
}

/**
 * Forget whatever other repo is still registered under this name. GitHub gives a
 * name to one repo at a time, so that registration is out of date.
 */
async function forgetHolder(tx: Db, { githubId, slug }: Named): Promise<void> {
  const stale = await tx
    .delete(corelliaRepos)
    .where(and(eq(sql`lower(${corelliaRepos.slug})`, slug.toLowerCase()), sql`${corelliaRepos.githubId} IS DISTINCT FROM ${githubId}`))
    .returning({ slug: corelliaRepos.slug });
  for (const holder of stale) await tx.delete(corelliaEnvelope).where(eq(corelliaEnvelope.repo, holder.slug));
}

async function move(tx: Db, from: string, to: string): Promise<void> {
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
