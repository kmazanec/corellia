/**
 * Which runs of GitHub Actions on a commit speak for a branch (ADR-066).
 *
 * GitHub files checks under the commit, and a commit can be on many branches.
 * Anybody can put the factory's commit on a branch of their fork, open a pull
 * request from that, and have checks fail or pass on it; so a run counts only when
 * it was for this branch of this repo.
 */

import type { RepoReads } from './repo-reads.js';

/** The branch whose checks are asked for. */
export interface Branch {
  /** GitHub's id for its repo. */
  repoId: string;
  name: string;
}

interface RawWorkflowRun {
  id: number;
  name?: string | null;
  path: string;
  workflow_id: number;
  event: string;
  check_suite_id?: number;
  head_branch: string | null;
  head_repository: { id: number } | null;
  created_at: string;
}

export interface OwnRun {
  /** GitHub's id for the workflow, which is the same on every commit. */
  workflow: number;
  /** What the workflow is called. */
  name: string;
  event: string;
  createdAt: number;
}

/** By the id of its check suite, the latest run of each workflow for each event. */
export type OwnRuns = ReadonlyMap<number, OwnRun>;

/** The runs on `sha` that were for `branch`, or null where the App may not read them. */
export async function readOwnRuns(reads: RepoReads, sha: string, branch: Branch): Promise<OwnRuns | null> {
  const runs = await reads.all<RawWorkflowRun>('actions', `/actions/runs?head_sha=${sha}&exclude_pull_requests=true`, 'workflow_runs');
  if (runs === null) return null;
  const latest = new Map<string, RawWorkflowRun>();
  const isOwn = (run: RawWorkflowRun) => String(run.head_repository?.id) === branch.repoId && run.head_branch === branch.name;
  for (const run of runs.filter(isOwn).sort((a, b) => a.id - b.id)) latest.set(`${run.workflow_id}@${run.event}`, run);
  return new Map(
    [...latest.values()].flatMap(({ check_suite_id: suite, workflow_id: workflow, name, path, event, created_at }) =>
      suite === undefined ? [] : [[suite, { workflow, name: name ?? path, event, createdAt: Date.parse(created_at) }] as const],
    ),
  );
}
