/**
 * Which events of the one shared log a job may read (ADR-064).
 *
 * The log holds every repo's runs, while the engine reads it for what this repo
 * has taught it. So a worker narrows its reads to its org's jobs on its own repo
 * while it runs one. The repo is GitHub's id, since a name can pass to another.
 *
 * Memory goes by what it is about as well as by who wrote it: a lesson for every
 * repo comes from the factory's own jobs, an improvement job files what it learned
 * about the repo whose run it answers, and an operator settles or merges a repo's
 * memories outside any job (ADR-060).
 */

import type { JobRecord } from '../contract/jobs.js';

export interface ReadScope extends Pick<JobRecord, 'repo' | 'repoId' | 'orgId'> {
  /** Whether also the events no job is stamped on, which do not say what repo they are about. */
  unstamped: boolean;
  /** The job an improvement job answers. What is remembered about that job's repo is in scope too. */
  answers?: string | null;
}

/** A repo of an org, each part as SQL. */
interface Place {
  slug: string;
  id: string;
  org: string;
}

/** The SQL condition for `scope` on `corellia_events`, with its values taken through `param`. */
export function withinScope({ repo, repoId, orgId, unstamped, answers }: ReadScope, param: (value: unknown) => string): string {
  const own: Place = { slug: `${param(repo)}::text`, id: `${param(repoId)}::text`, org: `${param(orgId)}::text` };
  const places = answers ? [own, placeOfJob(param(answers))] : [own];
  const remembered = [`e.payload#>>'{pointer,layer}' <> 'project'`, ...places.map(isAbout)];
  const parts = [
    `job_id IN (${jobsOf(own)})`,
    // Every memory event names a memory, and a memory names its layer and namespace.
    `(type LIKE 'memory-%' AND COALESCE(payload#>>'{pointer,id}', payload->>'existingId', payload->>'memoryId') IN (
        SELECT e.payload#>>'{pointer,id}' FROM corellia_events e
        WHERE e.type = 'memory-written' AND (${remembered.join(' OR ')})))`,
  ];
  if (unstamped) parts.push('job_id IS NULL');
  return `(${parts.join(' OR ')})`;
}

function placeOfJob(jobId: string): Place {
  const column = (name: string): string => `(SELECT ${name} FROM corellia_jobs WHERE id = ${jobId})`;
  return { slug: column('repo'), id: column('repo_id'), org: column('org_id') };
}

/** The ids of the org's jobs on the repo. Without GitHub's id for it, the name has to do. */
const jobsOf = ({ slug, id, org }: Place): string =>
  `SELECT id FROM corellia_jobs WHERE org_id IS NOT DISTINCT FROM ${org} AND repo_id IS NOT DISTINCT FROM ${id} AND (repo_id IS NOT NULL OR repo = ${slug})`;

/**
 * Whether the project memory written by event `e` is about `place`.
 *
 * Only the name says what a memory with no job is about, and one that merges
 * others may hold what they held. So once a job on another repo has written under
 * the name, there is no telling whose it is.
 */
function isAbout(place: Place): string {
  const { slug, id, org } = place;
  const isUnderItsName = (event: string): string => `lower(${event}.payload#>>'{pointer,namespace}') = lower(${slug})`;
  return `${subjectOf('e')} IN (${jobsOf(place)}) OR (e.job_id IS NULL AND ${isUnderItsName('e')} AND NOT EXISTS (
      SELECT FROM corellia_events w JOIN corellia_jobs j ON j.id = ${subjectOf('w')}
      WHERE w.type = 'memory-written' AND ${isUnderItsName('w')} AND (j.org_id <> COALESCE(${org}, '') OR j.repo_id <> COALESCE(${id}, ''))))`;
}

/**
 * The job whose repo the memory written by `event` is about: the job that wrote
 * it, unless that is an improvement job writing under another repo's name. Then
 * it is the job the queue made it to answer, or, for a revision of its pull
 * request, the one that its commission to revise names.
 */
const subjectOf = (event: string): string =>
  `(SELECT CASE WHEN by.kind = 'improvement' AND lower(by.repo) <> lower(${event}.payload#>>'{pointer,namespace}')
      THEN COALESCE(by.input#>>'{spec,originatingGoalId}', by.input#>>'{spec,commissioned,spec,originatingGoalId}') ELSE by.id END
    FROM corellia_jobs by WHERE by.id = ${event}.job_id)`;
