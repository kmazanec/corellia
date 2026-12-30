/**
 * Queueing a revision of a pull request (ADR-066). It is the same org's job on the
 * same repo as the one that opened it, for the same person, and runs on the terms
 * any commission there would: where those refuse it, nothing is queued.
 */

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaEvents, corelliaJobs } from '../db/schema.js';
import { criteriaOf, insertJob, parseFactoryEvent, revisionCommission, type PullRequestSnapshot, type ReviewItem } from '../factory.js';
import { underRepoTerms, withinCeiling } from '../settings/job-terms.js';
import { unfundable } from '../settings/spend-caps.js';
import type { KnownPullRequest, PullRequestJob } from './known-pull-request.js';

/** Queue the revision that deals with `items`, as part of `client`'s transaction. Gives its job's id, or why it may not run. */
export async function queueRevision(
  client: pg.PoolClient,
  { record, repo, origin, leftUsd }: KnownPullRequest,
  snapshot: PullRequestSnapshot,
  items: ReviewItem[],
  now: number,
): Promise<{ jobId: string } | { refused: string }> {
  const { orgId, commissionedBy, commissionedById, repoId } = origin;
  // The last job to change the pull request is the one whose criteria it now meets.
  const criteria = await criteriaMetBy(client, record.revisions.filter((r) => r.pushed).at(-1)?.jobId ?? origin.id);
  const commission = revisionCommission({ record, snapshot, items, origin: origin.input, criteria, leftUsd });
  const job = underRepoTerms(withinCeiling(commission, repo), repo.repo, repo);
  if ('problem' in job) return { refused: job.problem };
  // The reason is for everyone who can see the pull request in the console.
  const capped = orgId === null ? null : await unfundable(client, { orgId, commissionedBy, commissionedById, input: job.input, seesSpend: false }, now);
  if (capped !== null) return { refused: capped };
  const opts = {
    kind: 'product' as const,
    repoId,
    ...(orgId === null ? {} : { orgId }),
    ...(commissionedBy === null ? {} : { commissionedBy }),
    ...(commissionedById === null ? {} : { commissionedById }),
  };
  const queued = await insertJob(client, job.input, repo.repo, opts, now);
  return queued.ok ? { jobId: queued.job.id } : { refused: queued.message };
}

/** Take back a revision nobody has started on, as part of `client`'s transaction. */
export async function withdrawRevision(client: pg.PoolClient, { id }: PullRequestJob, why: string, now: number): Promise<void> {
  const db = drizzle(client);
  const withdrawn = await db
    .update(corelliaJobs)
    .set({ state: 'cancelled', detail: why, affinityWorkerId: null, updatedAt: now })
    .where(and(eq(corelliaJobs.id, id), eq(corelliaJobs.state, 'queued')))
    .returning({ id: corelliaJobs.id });
  if (withdrawn.length > 0) await db.execute(sql`SELECT pg_notify('corellia_jobs', ${id})`);
}

/** What a job's work was held to, less what a reviewer overruled in it. */
async function criteriaMetBy(client: pg.PoolClient, jobId: string): Promise<ReturnType<typeof criteriaOf>> {
  const rows = await drizzle(client)
    .select({ payload: corelliaEvents.payload })
    .from(corelliaEvents)
    .where(and(eq(corelliaEvents.jobId, jobId), inArray(corelliaEvents.type, ['goal-received', 'emitted', 'criterion-amended'])))
    .orderBy(asc(corelliaEvents.id));
  return criteriaOf(rows.flatMap((r) => parseFactoryEvent(r.payload) ?? []), jobId);
}
