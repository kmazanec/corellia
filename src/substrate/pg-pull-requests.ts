/**
 * Reading the factory's pull requests back from the log on Postgres (ADR-066).
 *
 * `projectPullRequests` defines what the log says of one. This gives it only the
 * events that decide the answer: those about the pull requests asked for, and of
 * the many times one stood differently, the last.
 */

import type pg from 'pg';

import { parseFactoryEvent } from '../contract/event-parser.js';
import type { PrConclusion } from '../contract/pull-request.js';
import { projectPullRequests } from '../pull-requests/record.js';
import type { PullRequestRecord } from '../pull-requests/types.js';

const URL = `(payload ->> 'url')`;
const NAMES_ITS_URL = `type IN ('pr-opened', 'pr-standing-changed', 'pr-revision-queued', 'pr-directed', 'pr-concluded', 'review-item-answered')`;

/** The index that keeps {@link readPullRequests} to the rows it needs. */
export const PULL_REQUEST_LOG_DDL = [`CREATE INDEX IF NOT EXISTS corellia_events_pull_request ON corellia_events (${URL}) WHERE ${NAMES_ITS_URL}`];

/** Which pull requests to read. A member left out does not narrow. */
export interface PullRequestFilter {
  urls?: readonly string[];
  /** Only those these jobs opened. */
  openedBy?: readonly string[];
  /** Only those opened by an org's jobs on a repo, both by GitHub's id. */
  repo?: { repoId: string; orgId: string };
  /** Whether it has ended. One closed and reopened has not. */
  concluded?: boolean;
  /** Only those that last ended in this way, at this moment or later. One reopened has not ended. */
  ended?: { as: PrConclusion; since: number };
}

/** The pull requests that `filter` lets through and a job on the queue opened, oldest first. */
export async function readPullRequests(c: pg.Pool | pg.ClientBase, filter: PullRequestFilter = {}): Promise<PullRequestRecord[]> {
  const { rows } = await c.query<{ job_id: string | null; payload: unknown }>(
    `WITH about AS NOT MATERIALIZED (
       SELECT id, at, job_id, goal_id, type, payload, ${URL} AS url FROM corellia_events WHERE ${NAMES_ITS_URL}
     ),
     opened AS (
       SELECT o.id, o.job_id, o.url, stood.id AS stood
       FROM about o
       JOIN corellia_jobs j ON j.id = o.job_id
       CROSS JOIN LATERAL (
         SELECT max(id) AS id FROM about WHERE url = o.url AND type = 'pr-standing-changed' AND goal_id = o.job_id AND id > o.id
       ) stood
       LEFT JOIN LATERAL (
         SELECT id, at, payload ->> 'conclusion' AS conclusion FROM about
         WHERE url = o.url AND type = 'pr-concluded' AND goal_id = o.job_id AND id > o.id
         ORDER BY id DESC LIMIT 1
       ) ended ON ended.conclusion <> 'closed' OR stood.id IS NULL OR stood.id < ended.id
       WHERE o.type = 'pr-opened'
         AND NOT EXISTS (SELECT FROM about later JOIN corellia_jobs ON corellia_jobs.id = later.job_id
                         WHERE later.url = o.url AND later.type = 'pr-opened' AND later.id > o.id)
         AND ($1::text[] IS NULL OR o.url = ANY ($1))
         AND ($2::text[] IS NULL OR o.job_id = ANY ($2))
         AND ($3::text IS NULL OR (j.repo_id = $3 AND j.org_id = $4))
         AND ($5::boolean IS NULL OR (ended.id IS NOT NULL) = $5)
         AND ($6::text IS NULL OR (ended.conclusion = $6 AND ended.at >= $7))
     )
     SELECT e.id, e.job_id, e.payload FROM opened o
     JOIN about e ON e.url = o.url AND e.id >= o.id AND (e.type <> 'pr-standing-changed' OR e.id = o.stood)
     UNION ALL
     SELECT p.id, p.job_id, p.payload FROM opened o
     JOIN about r ON r.url = o.url AND r.type = 'pr-revision-queued' AND r.goal_id = o.job_id
     JOIN corellia_events p ON p.job_id = r.payload ->> 'jobId' AND p.type = 'branch-pushed'
     ORDER BY id`,
    [
      filter.urls ?? null,
      filter.openedBy ?? null,
      filter.repo?.repoId ?? null,
      filter.repo?.orgId ?? null,
      filter.concluded ?? null,
      filter.ended?.as ?? null,
      filter.ended?.since ?? null,
    ],
  );
  return projectPullRequests(
    rows.flatMap(({ job_id: jobId, payload }) => {
      const event = parseFactoryEvent(payload);
      return event === null ? [] : [{ jobId, event }];
    }),
  );
}
