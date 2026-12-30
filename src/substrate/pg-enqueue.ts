/**
 * Queueing a job straight onto the Postgres job table, for a process that has
 * the database but no control plane beside it (the `corellia` CLI). The control
 * plane writes the same row through its own client.
 */

import type pg from 'pg';

import type { CommissionInput } from '../contract/brief.js';
import type { EnqueueOptions, JobCommandResult } from '../contract/jobs.js';
import { jobFromRow } from './pg-job-rows.js';
import { pgJson, pgText } from './pg-text.js';
import { ensureJobSchema } from './pg-worker-link.js';

export async function enqueueJob(
  pool: pg.Pool,
  input: CommissionInput,
  repo: string,
  opts: EnqueueOptions & { now?: () => number } = {},
): Promise<JobCommandResult> {
  await ensureJobSchema(pool);
  const { rows } = await pool.query(
    `INSERT INTO corellia_jobs (id, repo, title, input, state, created_at, updated_at, kind, org_id, commissioned_by)
     VALUES ($1, $2, $3, $4, 'queued', $5, $5, $6, $7, $8)
     ON CONFLICT (id) DO NOTHING
     RETURNING *`,
    [
      input.id,
      repo,
      pgText(input.title),
      pgJson(input),
      (opts.now ?? Date.now)(),
      opts.kind ?? 'product',
      opts.orgId ?? null,
      opts.commissionedBy ?? null,
    ],
  );
  if (rows.length === 0) return { ok: false, error: 'conflict', message: `job ${input.id} already exists` };
  await pool.query(`SELECT pg_notify('corellia_jobs', $1)`, [input.id]);
  return { ok: true, job: jobFromRow(rows[0]) };
}
