/**
 * What the database knows of a pull request the factory opened (ADR-066): what the
 * log says of it, the jobs that have worked on it, and the repo it is on.
 */

import { inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaJobs } from '../db/schema.js';
import {
  DEFAULT_SPEND_CEILING_USD,
  readPullRequests,
  TERMINAL_JOB_STATES,
  toUsd,
  type CommissionInput,
  type JobKind,
  type PullRequestRecord,
  type RevisionJob,
} from '../factory.js';
import { readyRepoById, type ReadyRepo } from '../proposals/ready-repos.js';

export interface PullRequestJob extends RevisionJob {
  id: string;
  updatedAt: number;
}
/** The job that opened it, whose terms every revision runs on. */
export interface OriginJob extends PullRequestJob {
  input: CommissionInput;
  kind: JobKind;
  orgId: string | null;
  repoId: string;
  commissionedBy: string | null;
  commissionedById: string | null;
}

export interface KnownPullRequest {
  record: PullRequestRecord;
  repo: ReadyRepo;
  origin: OriginJob;
  /** The jobs of its revisions, by id. */
  jobs: ReadonlyMap<string, PullRequestJob>;
  /** The job of the last one; null when there has been none. */
  last: PullRequestJob | null;
  /** What everything spent on it leaves of what may be; null where the job that opened it had no ceiling of its own. */
  leftUsd: number | null;
  /** The same for as long as nothing here that a decision rests on has changed. */
  version: string;
}

/** Null when it is not to be acted on: its repo is no longer enabled for the org whose job opened it. */
export async function readKnown(c: pg.Pool | pg.PoolClient, url: string): Promise<KnownPullRequest | null> {
  const [record] = await readPullRequests(c, { urls: [url] });
  if (record === undefined) return null;
  const { id, state, detail, updatedAt, input, kind, orgId, repoId, commissionedBy, commissionedById } = corelliaJobs;
  const spentMicros = sql<number>`spent_micros`.mapWith(Number);
  const ids = [record.pullRequest.openedBy, ...record.revisions.map((r) => r.jobId)];
  const all = await drizzle(c)
    .select({ id, state, detail, updatedAt, input, kind, orgId, repoId, commissionedBy, commissionedById, spentMicros })
    .from(corelliaJobs)
    .where(inArray(id, ids));
  const jobs = new Map(all.map((job) => [job.id, job]));
  const origin = jobs.get(record.pullRequest.openedBy);
  if (origin === undefined || origin.repoId === null) return null;
  const repo = await readyRepoById(drizzle(c), origin.repoId);
  if (repo === null || (origin.orgId !== null && origin.orgId !== repo.orgId)) return null;

  const spentUsd = toUsd(all.reduce((sum, j) => sum + j.spentMicros, 0));
  const ceilingUsd = ceilingOf(origin.kind, origin.input.spendCeilingUsd);
  return {
    record,
    repo,
    origin: { ...origin, repoId: origin.repoId },
    jobs,
    last: jobs.get(record.revisions.at(-1)?.jobId ?? '') ?? null,
    leftUsd: ceilingUsd === null ? null : ceilingUsd + record.allowedUsd - spentUsd,
    version: JSON.stringify([{ ...record, answers: [...record.answers] }, repo, all.map((j) => [j.id, j.state]).sort()]),
  };
}

/** What a job that names `ceilingUsd` may spend over all its runs. Null for an improvement job that names nothing, which its repo's envelope bounds (ADR-056). */
export function ceilingOf(kind: JobKind | undefined, ceilingUsd: number | undefined): number | null {
  return ceilingUsd ?? (kind === 'improvement' ? null : DEFAULT_SPEND_CEILING_USD);
}

/** Whether a job is still to run, running, or waiting for an answer. */
export const isUnderWay = ({ state }: Pick<PullRequestJob, 'state'>): boolean => !TERMINAL_JOB_STATES.includes(state);
