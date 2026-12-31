/**
 * Putting a job on the Postgres queue. Everything that queues one does it here:
 * the control plane's commissions and approvals, the improvement loop, and the
 * `corellia` CLI, so a job is the same row whoever asked for it.
 */

import type pg from 'pg';

import type { CommissionInput } from '../contract/brief.js';
import type { EnqueueOptions, JobCommandResult } from '../contract/jobs.js';
import { ensureJobSchema } from './job-schema.js';
import { jobFromRow, type JobRow } from './pg-job-rows.js';
import { pgJson, pgText } from './pg-text.js';

/** The registry's id for a repo of this name, unless the job's org is not the one it is registered to. */
const REGISTERED_ID = `(SELECT github_id FROM corellia_repos WHERE slug = $2 AND status <> 'revoked' AND ($7::text IS NULL OR org_id = $7))`;

/**
 * Queue a job on `c`, and tell listening control planes. Given a client inside a
 * transaction, the job exists if and only if the rest of the transaction does.
 */
export async function insertJob(c: pg.Pool | pg.ClientBase, input: CommissionInput, repo: string, opts: EnqueueOptions, now: number): Promise<JobCommandResult> {
  const { rows } = await c.query<JobRow>(
    `WITH added AS (
       INSERT INTO corellia_jobs (id, repo, title, input, state, created_at, updated_at, kind, org_id, repo_id, commissioned_by, commissioned_by_id)
       VALUES ($1, $2, $3, $4, 'queued', $5, $5, $6, $7, COALESCE($8, ${REGISTERED_ID}), $9, $10)
       ON CONFLICT (id) DO NOTHING
       RETURNING *
     )
     SELECT added.*, pg_notify('corellia_jobs', added.id) FROM added`,
    [
      input.id,
      repo,
      pgText(input.title),
      pgJson(input),
      now,
      opts.kind ?? 'product',
      opts.orgId ?? null,
      opts.repoId ?? null,
      opts.commissionedBy ?? null,
      opts.commissionedById ?? null,
    ],
  );
  const [row] = rows;
  return row ? { ok: true, job: jobFromRow(row) } : { ok: false, error: 'conflict', message: `job ${input.id} already exists` };
}

/** Queue a job from a process that has the database but no control plane beside it. */
export async function enqueueJob(
  pool: pg.Pool,
  input: CommissionInput,
  repo: string,
  opts: EnqueueOptions & { now?: () => number } = {},
): Promise<JobCommandResult> {
  await ensureJobSchema(pool);
  return insertJob(pool, input, repo, opts, (opts.now ?? Date.now)());
}
