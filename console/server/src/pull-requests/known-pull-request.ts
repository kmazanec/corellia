/**
 * What the database knows of a pull request the factory opened (ADR-066): what the
 * log says of it, the jobs that have worked on it, and the repo it is on.
 */

import { inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaJobs } from '../db/schema.js';
import { DEFAULT_SPEND_CEILING_USD, readPullRequests, TERMINAL_JOB_STATES, toUsd, type CommissionInput, type JobState, type PullRequestRecord } from '../factory.js';
import { readyRepoById, type ReadyRepo } from '../proposals/ready-repos.js';

export interface PullRequestJob {
  id: string;
  state: JobState;
  detail: string | null;
  updatedAt: number;
}
/** The job that opened it, whose terms every revision runs on. */
export interface OriginJob extends PullRequestJob {
  input: CommissionInput;
  orgId: string | null;
  repoId: string;
  commissionedBy: string | null;
  commissionedById: string | null;
}

export interface KnownPullRequest {
  record: PullRequestRecord;
  repo: ReadyRepo;
  origin: OriginJob;
  /** The job of the last revision; null when there has been none. */
  last: PullRequestJob | null;
  /** What everything spent on it leaves of what may be. */
  leftUsd: number;
  /** The same for as long as nothing here that a decision rests on has changed. */
  version: string;
}

/** Null when it is not to be acted on: its repo is no longer enabled for the org whose job opened it. */
export async function readKnown(c: pg.Pool | pg.PoolClient, url: string): Promise<KnownPullRequest | null> {
  const [record] = await readPullRequests(c, { urls: [url] });
  if (record === undefined) return null;
  const { id, state, detail, updatedAt, input, orgId, repoId, commissionedBy, commissionedById } = corelliaJobs;
  const spentMicros = sql<number>`spent_micros`.mapWith(Number);
  const ids = [record.pullRequest.openedBy, ...record.revisions.map((r) => r.jobId)];
  const jobs = await drizzle(c)
    .select({ id, state, detail, updatedAt, input, orgId, repoId, commissionedBy, commissionedById, spentMicros })
    .from(corelliaJobs)
    .where(inArray(id, ids));
  const job = (wanted: string | undefined) => jobs.find((j) => j.id === wanted);
  const origin = job(record.pullRequest.openedBy);
  if (origin === undefined || origin.repoId === null) return null;
  const repo = await readyRepoById(drizzle(c), origin.repoId);
  if (repo === null || (origin.orgId !== null && origin.orgId !== repo.orgId)) return null;

  const last = job(record.revisions.at(-1)?.jobId);
  const spentUsd = toUsd(jobs.reduce((sum, j) => sum + j.spentMicros, 0));
  return {
    record,
    repo,
    origin: { ...origin, repoId: origin.repoId },
    last: last ?? null,
    leftUsd: (origin.input.spendCeilingUsd ?? DEFAULT_SPEND_CEILING_USD) + record.allowedUsd - spentUsd,
    version: JSON.stringify([{ ...record, answers: [...record.answers] }, repo, jobs.map((j) => [j.id, j.state]).sort()]),
  };
}

/** Whether a job is still to run, running, or waiting for an answer. */
export const isUnderWay = ({ state }: Pick<PullRequestJob, 'state'>): boolean => !TERMINAL_JOB_STATES.includes(state);
