/** Reads what the claim rules need from Postgres (ADR-056, ADR-063). */

import type pg from 'pg';

import { ANY_REPO, type WorkerRecord } from '../contract/jobs.js';
import type { ClaimFacts, RepoRegistration } from './claim-rules.js';
import { openEnvelopes } from './pg-envelope.js';
import { jobFromRow, type JobRow } from './pg-job-rows.js';
import { readCappedBudgets } from './pg-org-budgets.js';

interface WorkerRow {
  id: string;
  repos: string[];
  host: string;
  started_at: string;
  last_seen_at: string;
  current_job_id: string | null;
}

/** The facts about every queued and running job, or only those on `repos`. */
export async function readClaimFacts(c: pg.ClientBase | pg.Pool, now: number, repos: string[] | null = null): Promise<ClaimFacts> {
  const jobs = await c.query<JobRow>(
    `SELECT * FROM corellia_jobs WHERE state IN ('queued', 'running') AND ($1::text[] IS NULL OR repo = ANY($1))`,
    [repos],
  );
  const active = jobs.rows.map(jobFromRow);
  if (!active.some((j) => j.state === 'queued')) {
    return { now, active, registry: new Map(), envelopes: new Map(), budgets: new Map(), workers: [], deferredUntil: new Map(), spentMicros: new Map() };
  }
  const slugs = [...new Set(active.map((j) => j.repo))];
  const waitingOrgs = [...new Set(active.flatMap((j) => (j.state === 'queued' ? (j.orgId ?? []) : [])))];
  return {
    now,
    active,
    registry: await readRegistry(c, slugs),
    envelopes: await openEnvelopes(c, slugs, now),
    budgets: await readCappedBudgets(c, waitingOrgs, now),
    workers: await readWorkers(c),
    deferredUntil: new Map(jobs.rows.flatMap((r) => (r.not_before === null ? [] : [[r.id, Number(r.not_before)]]))),
    spentMicros: new Map(jobs.rows.map((r) => [r.id, Number(r.spent_micros)])),
  };
}

/** The repos `repos` names, with {@link ANY_REPO} spelled out as every registered one. */
export async function coveredRepos(c: pg.ClientBase, repos: string[]): Promise<string[]> {
  if (!repos.includes(ANY_REPO)) return repos;
  const { rows } = await c.query<{ slug: string }>('SELECT slug FROM corellia_repos');
  return [...new Set([...repos.filter((r) => r !== ANY_REPO), ...rows.map((r) => r.slug)])];
}

export async function readRegistry(c: pg.ClientBase | pg.Pool, slugs: string[]): Promise<Map<string, RepoRegistration>> {
  const { rows } = await c.query<{ slug: string; org_id: string; status: string; github_id: string | null }>(
    'SELECT slug, org_id, status, github_id FROM corellia_repos WHERE slug = ANY($1)',
    [slugs],
  );
  return new Map(rows.map((r) => [r.slug, { orgId: r.org_id, status: r.status, githubId: r.github_id }]));
}

async function readWorkers(c: pg.ClientBase | pg.Pool): Promise<WorkerRecord[]> {
  const { rows } = await c.query<WorkerRow>('SELECT * FROM corellia_workers');
  return rows.map((r) => ({
    id: r.id,
    repos: r.repos,
    host: r.host,
    startedAt: Number(r.started_at),
    lastSeenAt: Number(r.last_seen_at),
    currentJobId: r.current_job_id,
  }));
}
