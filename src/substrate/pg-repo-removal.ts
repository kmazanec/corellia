/**
 * Taking a repo out of the registry for good (ADR-054).
 *
 * The registration and the standing envelope go. The event log, the job records,
 * and what was spent stay: they are history. What is left of the repo itself is a
 * record that it was removed, by GitHub's id, which is what lets workers delete
 * the clones they hold of it (ADR-064).
 */

import type pg from 'pg';

import { lockRunningSet } from './claim-lock.js';
import { settleEnvelopes } from './pg-envelope.js';
import { notifyJob, type JobRow } from './pg-job-rows.js';
import { settleSpend } from './pg-spend-ledger.js';

/** The registration to remove, as it was read. */
export interface Registration {
  slug: string;
  /** Null for a repo registered without one. Its removal leaves no record, because a name may be another repo's tomorrow. */
  githubId: string | null;
  orgId: string;
}

export type RepoRemoval =
  | { outcome: 'removed'; /** How the repo stood until then. */ status: string }
  | { outcome: 'busy'; /** How many jobs are running on it. */ running: number }
  | { outcome: 'not-registered' };

/**
 * Remove a repo, in the transaction `c` is in, unless a job is running on it: a
 * run cannot be stopped from here, and it may be about to push. Waiting jobs end,
 * for a person to act on. A job whose worker went silent is waiting too: nothing
 * else might ever release it.
 */
export async function removeRepo(c: pg.PoolClient, repo: Registration, by: string, now: number): Promise<RepoRemoval> {
  await lockRunningSet(c);
  const { rows } = await c.query<{ status: string }>(
    'SELECT status FROM corellia_repos WHERE slug = $1 AND org_id = $2 AND github_id IS NOT DISTINCT FROM $3 FOR UPDATE',
    [repo.slug, repo.orgId, repo.githubId],
  );
  if (rows[0] === undefined) return { outcome: 'not-registered' };

  const { running, waiting } = await jobsOn(c, repo, now);
  if (running > 0) return { outcome: 'busy', running };
  await endWaiting(c, waiting, `${repo.slug} was removed from the factory by ${by}. If this work is still wanted, enable the repo again and commission it anew.`, now);
  await c.query('DELETE FROM corellia_envelope WHERE repo = $1', [repo.slug]);
  await c.query('DELETE FROM corellia_repos WHERE slug = $1', [repo.slug]);
  if (repo.githubId !== null) {
    await c.query(
      `INSERT INTO corellia_repo_removals AS known (github_id, removals, org_id, slug, removed_by, removed_at)
       VALUES ($1, 1, $2, $3, $4, $5)
       ON CONFLICT (github_id) DO UPDATE SET removals = known.removals + 1, org_id = $2, slug = $3, removed_by = $4, removed_at = $5`,
      [repo.githubId, repo.orgId, repo.slug, by, now],
    );
  }
  return { outcome: 'removed', status: rows[0].status };
}

/** How many times each of these repos has been removed. One that never was is not in the answer. */
export async function readRemovals(c: pg.Pool | pg.ClientBase, githubIds: readonly string[]): Promise<Map<string, number>> {
  const { rows } = await c.query<{ github_id: string; removals: number }>(
    'SELECT github_id, removals FROM corellia_repo_removals WHERE github_id = ANY($1)',
    [githubIds],
  );
  return new Map(rows.map((r) => [r.github_id, r.removals]));
}

/**
 * The repo's unfinished jobs: its org's, and the operator's own. A job of the
 * operator's that names no repo id is for any checkout with that name, so it
 * counts while it runs and is otherwise left to wait for one.
 */
async function jobsOn(c: pg.PoolClient, { slug, githubId, orgId }: Registration, now: number): Promise<{ running: number; waiting: string[] }> {
  type Unfinished = Pick<JobRow, 'id' | 'state' | 'lease_until' | 'org_id' | 'repo_id'>;
  const { rows } = await c.query<Unfinished>(
    `SELECT id, state, lease_until, org_id, repo_id FROM corellia_jobs
     WHERE state IN ('queued', 'parked', 'running')
       AND (org_id = $2 OR org_id IS NULL)
       AND (repo_id = $1 OR (repo_id IS NULL AND lower(repo) = lower($3) AND ($1::text IS NULL OR org_id IS NULL)))
     ORDER BY id FOR UPDATE`,
    [githubId, orgId, slug],
  );
  const isHeld = (job: Unfinished): boolean => job.state === 'running' && Number(job.lease_until) >= now;
  const isAnyCheckouts = (job: Unfinished): boolean => job.org_id === null && job.repo_id === null;
  return {
    running: rows.filter(isHeld).length,
    waiting: rows.filter((job) => !isHeld(job) && !isAnyCheckouts(job)).map((job) => job.id),
  };
}

/** End jobs no worker holds, and settle what a silent worker's run had spent. */
async function endWaiting(c: pg.PoolClient, jobIds: string[], detail: string, now: number): Promise<void> {
  const { rows } = await c.query<JobRow>(
    `UPDATE corellia_jobs
     SET state = 'blocked', detail = $2, brief = NULL, answer = NULL, answered_by = NULL, resume = NULL,
         affinity_worker_id = NULL, lease_until = NULL, not_before = NULL, updated_at = $3
     WHERE id = ANY($1) RETURNING *`,
    [jobIds, detail, now],
  );
  await settleEnvelopes(c, rows, now);
  await settleSpend(c, rows, now, { cutShort: true });
  for (const { id } of rows) await notifyJob(c, id);
}
