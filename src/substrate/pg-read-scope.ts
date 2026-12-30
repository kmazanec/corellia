/**
 * Which events of the one shared log a job may read (ADR-064).
 *
 * The log holds every repo's runs, while the engine reads it for what this repo
 * has taught it. So a worker narrows its reads to one repo's jobs while it runs
 * one. Memory goes by what it is about instead of who wrote it: a lesson for
 * every repo comes from the factory's own jobs, and an operator settles or merges
 * a repo's memories outside any job (ADR-060).
 */

export interface ReadScope {
  /** The repo, as the queue keys it. */
  repo: string;
  /** Whether also the events no job is stamped on, which do not say what repo they are about. */
  unstamped: boolean;
}

/** The SQL condition for `scope` on `corellia_events`, with its values taken through `param`. */
export function withinScope({ repo, unstamped }: ReadScope, param: (value: unknown) => string): string {
  const slug = param(repo);
  const parts = [
    `job_id IN (SELECT id FROM corellia_jobs WHERE repo = ${slug})`,
    // Every memory event names a memory, and a memory names its layer and namespace.
    `(type LIKE 'memory-%' AND COALESCE(payload#>>'{pointer,id}', payload->>'existingId', payload->>'memoryId') IN (
        SELECT payload#>>'{pointer,id}' FROM corellia_events
        WHERE type = 'memory-written'
          AND (payload#>>'{pointer,layer}' <> 'project' OR lower(payload#>>'{pointer,namespace}') = lower(${slug}))))`,
  ];
  if (unstamped) parts.push('job_id IS NULL');
  return `(${parts.join(' OR ')})`;
}
