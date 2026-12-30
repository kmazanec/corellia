/**
 * Which events of the one shared log a job may read (ADR-064).
 *
 * The log holds every repo's runs, while the engine reads it for what this repo
 * has taught it. So a worker narrows its reads to its org's jobs on its own repo
 * while it runs one. The repo is GitHub's id, since a name can pass to another.
 *
 * Memory goes by what it is about as well as by who wrote it: a lesson for every
 * repo comes from the factory's own jobs, and an operator settles or merges a
 * repo's memories outside any job (ADR-060).
 */

import type { JobRecord } from '../contract/jobs.js';

export interface ReadScope extends Pick<JobRecord, 'repo' | 'repoId' | 'orgId'> {
  /** Whether also the events no job is stamped on, which do not say what repo they are about. */
  unstamped: boolean;
}

/** The SQL condition for `scope` on `corellia_events`, with its values taken through `param`. */
export function withinScope({ repo, repoId, orgId, unstamped }: ReadScope, param: (value: unknown) => string): string {
  const [slug, id, org] = [param(repo), `${param(repoId)}::text`, `${param(orgId)}::text`];
  const isOwn = `org_id IS NOT DISTINCT FROM ${org} AND repo_id IS NOT DISTINCT FROM ${id}${repoId === null ? ` AND repo = ${slug}` : ''}`;
  const isAnothers = `(org_id <> COALESCE(${org}, '') OR repo_id <> COALESCE(${id}, ''))`;
  const ownJobs = `job_id IN (SELECT id FROM corellia_jobs WHERE ${isOwn})`;
  // Only the name says what a memory with no job is about, and one that merges
  // others may hold what they held. So once another repo's job has written under
  // the name, there is no telling whose it is.
  const settledForRepo = `job_id IS NULL AND lower(payload#>>'{pointer,namespace}') = lower(${slug}) AND NOT EXISTS (
      SELECT FROM corellia_events w JOIN corellia_jobs j ON j.id = w.job_id
      WHERE w.type = 'memory-written' AND lower(w.payload#>>'{pointer,namespace}') = lower(${slug}) AND ${isAnothers})`;
  const parts = [
    ownJobs,
    // Every memory event names a memory, and a memory names its layer and namespace.
    `(type LIKE 'memory-%' AND COALESCE(payload#>>'{pointer,id}', payload->>'existingId', payload->>'memoryId') IN (
        SELECT payload#>>'{pointer,id}' FROM corellia_events
        WHERE type = 'memory-written' AND (payload#>>'{pointer,layer}' <> 'project' OR ${ownJobs} OR (${settledForRepo}))))`,
  ];
  if (unstamped) parts.push('job_id IS NULL');
  return `(${parts.join(' OR ')})`;
}
