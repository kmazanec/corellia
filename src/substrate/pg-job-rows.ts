/** `corellia_jobs` rows as the jobs contract sees them. */

import type pg from 'pg';

import type { JobRecord, JobResume } from '../contract/jobs.js';

export interface JobRow {
  id: string;
  repo: string;
  repo_id: string | null;
  title: string;
  input: JobRecord['input'];
  state: JobRecord['state'];
  created_at: string;
  updated_at: string;
  worker_id: string | null;
  affinity_worker_id: string | null;
  lease_until: string | null;
  attempts: number;
  brief: JobRecord['brief'];
  answer: string | null;
  answered_by: string | null;
  detail: string | null;
  kind: JobRecord['kind'];
  org_id: string | null;
  commissioned_by: string | null;
  commissioned_by_id: string | null;
  key_source: JobRecord['keySource'];
  key_id: string | null;
  /** What this job has been charged to its repo's standing envelope so far. Bookkeeping, not part of the contract. */
  envelope_usd: number;
  /** What its runs have spent so far, as its ceiling counts it, up to the last time it stopped. Bookkeeping. */
  spent_micros: string;
  /** The answer a running job was claimed with, kept until it parks or finishes. Bookkeeping. */
  resume: JobResume | null;
  /** How many times in a row an outage has put the job off, and when it may be tried again. Bookkeeping. */
  deferrals: number;
  not_before: string | null;
  /** What the last claim was given to spend, and who pays for it. Bookkeeping, as above. */
  granted_micros: string | null;
  markup_bps: number;
  billed_to: string | null;
  billed_from: string | null;
}

export function jobFromRow(r: JobRow): JobRecord {
  return {
    id: r.id,
    repo: r.repo,
    repoId: r.repo_id,
    title: r.title,
    input: r.input,
    state: r.state,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    workerId: r.worker_id,
    affinityWorkerId: r.affinity_worker_id,
    leaseUntil: r.lease_until === null ? null : Number(r.lease_until),
    attempts: r.attempts,
    brief: r.brief,
    answer: r.answer,
    answeredBy: r.answered_by,
    detail: r.detail,
    kind: r.kind,
    orgId: r.org_id,
    commissionedBy: r.commissioned_by,
    commissionedById: r.commissioned_by_id,
    keySource: r.key_source,
    keyId: r.key_id,
  };
}

/** Tell listening control planes a job row changed. Delivered on commit. */
export function notifyJob(c: pg.PoolClient, jobId: string): Promise<unknown> {
  return c.query("SELECT pg_notify('corellia_jobs', $1)", [jobId]);
}
