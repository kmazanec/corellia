/**
 * Queueing a revision of a pull request (ADR-066). It is the same org's job on the
 * same repo and of the same kind as the one that opened it, for the same person, and
 * runs on the terms any commission there would: where those refuse it, nothing is
 * queued.
 */

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaEvents, corelliaJobs } from '../db/schema.js';
import { criteriaOf, insertJob, parseFactoryEvent, revisionCommission, withdrawnBecause, type CommissionInput, type GoverningCriteria, type PullRequestSnapshot, type ReviewItem } from '../factory.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';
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
  const { kind, orgId, commissionedBy, commissionedById, repoId } = origin;
  // What the pull request holds now was made by the last job to push to it.
  const held = await heldTo(client, record.revisions.filter((r) => r.pushes.length > 0).at(-1)?.jobId ?? origin.id);
  const job = onTerms(revisionCommission({ record, snapshot, items, origin: origin.input, held, leftUsd }), repo);
  if ('problem' in job) return { refused: job.problem };
  // The reason is for everyone who can see the pull request in the console.
  const capped = orgId === null ? null : await unfundable(client, { orgId, commissionedBy, commissionedById, input: job.input, seesSpend: false }, now);
  if (capped !== null) return { refused: capped };
  const opts = {
    kind,
    repoId,
    ...(orgId === null ? {} : { orgId }),
    ...(commissionedBy === null ? {} : { commissionedBy }),
    ...(commissionedById === null ? {} : { commissionedById }),
  };
  const queued = await insertJob(client, job.input, repo.repo, opts, now);
  return queued.ok ? { jobId: queued.job.id } : { refused: queued.message };
}

/** A revision with no ceiling keeps none: the envelope it draws on bounds it, and the repo's would have it wait until that much is left there. */
function onTerms(commission: CommissionInput, repo: ReadyRepo): ReturnType<typeof underRepoTerms> {
  const terms = commission.spendCeilingUsd === undefined ? { ...repo, ceilingUsd: null } : repo;
  return underRepoTerms(withinCeiling(commission, terms), repo.repo, terms);
}

/** Take back a revision nobody has started on, as part of `client`'s transaction. `why` reads on from “because”. */
export async function withdrawRevision(client: pg.PoolClient, { id }: PullRequestJob, why: string, now: number): Promise<void> {
  const db = drizzle(client);
  const withdrawn = await db
    .update(corelliaJobs)
    .set({ state: 'cancelled', detail: withdrawnBecause(why), affinityWorkerId: null, updatedAt: now })
    .where(and(eq(corelliaJobs.id, id), eq(corelliaJobs.state, 'queued')))
    .returning({ id: corelliaJobs.id });
  if (withdrawn.length > 0) await db.execute(sql`SELECT pg_notify('corellia_jobs', ${id})`);
}

/** What a job's work was held to, less what a reviewer overruled in it, and what of that it did not meet. */
async function heldTo(client: pg.PoolClient, jobId: string): Promise<GoverningCriteria> {
  const rows = await drizzle(client)
    .select({ payload: corelliaEvents.payload })
    .from(corelliaEvents)
    .where(and(eq(corelliaEvents.jobId, jobId), inArray(corelliaEvents.type, ['goal-received', 'emitted', 'criterion-amended', 'round-assessed'])))
    .orderBy(asc(corelliaEvents.id));
  return criteriaOf(rows.flatMap((r) => parseFactoryEvent(r.payload) ?? []), jobId);
}
