/**
 * Bringing an open pull request's branch into a job's checkout, for a job that
 * revises it (ADR-066). The checkout itself stays where it is: the tree starts from
 * the commit this fetches.
 */

import type { EventStore } from '../contract/events.js';
import type { ClaimedJob } from '../contract/jobs.js';
import type { RevisePrSpec } from '../contract/pull-request.js';
import { knownRemoteHead, pushTargetFor } from '../engine/git-push.js';
import { DEFAULT_REMOTE } from '../engine/pr-boundary.js';
import { unansweredItems } from '../engine/revision/answers.js';
import { whyNotOurs, type PullRequestRevision } from '../engine/revision/pull-request-revision.js';
import { runGit } from '../library/repo-git.js';
import { revisePrInput } from '../library/revise-pr-spec.js';
import { WorkspaceOutage, WorkspaceRefusal } from '../workspace/failures.js';
import { fetchBranch } from '../workspace/fetch-branch.js';
import { pushesToJobsRepo, type JobEngine, type JobWorkspace } from './job-engine.js';

/** Where the revision starts, or null for a job that revises nothing or has nothing left to do. */
export async function revisionStart(
  claimed: ClaimedJob,
  workspace: JobWorkspace,
  { jobs, store }: { jobs: JobEngine; store: EventStore },
): Promise<PullRequestRevision | null> {
  const { job } = claimed;
  if (job.input.rootType !== 'revise-pr' || !jobs.usesCredentials) return null;
  const problem = revisePrInput(job.input.spec);
  if (problem !== null) throw new WorkspaceRefusal(`this revision does not say what to revise: ${problem}`);
  const spec = job.input.spec as RevisePrSpec;
  if ((await unansweredItems(job.id, spec, store)).length === 0) return null;

  const { repoRoot, defaultBranch } = workspace;
  const { branch, url } = spec.pullRequest;
  const notOurs = await whyNotOurs(spec.pullRequest, { store, repoRoot, repo: job.repo, defaultBranch });
  if (notOurs !== null) throw new WorkspaceRefusal(`${url} cannot be revised: ${notOurs}`);

  const startSha = await fetchHead(claimed, workspace, spec, jobs);
  return { spec, startSha, beforeSha: (await hasPushed(job.id, branch, store)) && isAncestor(repoRoot, spec.headSha, startSha) ? spec.headSha : startSha };
}

/** Fetch the branch, with the credential and from the place it will be pushed back to. */
async function fetchHead(claimed: ClaimedJob, workspace: JobWorkspace, { pullRequest }: RevisePrSpec, jobs: JobEngine): Promise<string> {
  const { repo } = claimed.job;
  const { repoRoot } = workspace;
  const { branch, url } = pullRequest;
  const from = pushTargetFor({ repo: pushesToJobsRepo(claimed, workspace) ? repo : null }, repoRoot, DEFAULT_REMOTE);
  if (from === null) throw new WorkspaceRefusal(`${url} cannot be revised: the checkout has no "${DEFAULT_REMOTE}" remote to fetch ${branch} from`);

  const fetched = await fetchBranch({
    checkout: ['-C', repoRoot],
    cwd: repoRoot,
    from,
    branch,
    into: `refs/remotes/${DEFAULT_REMOTE}/${branch}`,
    token: await jobs.cloneToken(claimed),
  });
  switch (fetched.is) {
    case 'gone':
      throw new WorkspaceRefusal(`${url} cannot be revised: ${repo} no longer has its branch, ${branch}`);
    case 'turned-down':
      throw new WorkspaceRefusal(`GitHub did not let the factory read ${branch} of ${repo}: ${fetched.said}`);
    case 'cut-short':
      throw new WorkspaceOutage(`getting ${branch} of ${repo} was cut short: git ran out of time`);
    case 'failed':
      throw new WorkspaceOutage(`could not fetch ${branch} of ${repo}: ${fetched.said}`);
    case 'fetched': {
      const head = knownRemoteHead(repoRoot, branch, DEFAULT_REMOTE);
      if (head === null) throw new WorkspaceOutage(`${branch} of ${repo} was fetched and cannot be read`);
      return head;
    }
  }
}

/** Whether an earlier run of this job put work of its own on the branch. */
async function hasPushed(jobId: string, branch: string, store: EventStore): Promise<boolean> {
  return (await store.list({ type: 'branch-pushed' })).some(
    (e) => e.type === 'branch-pushed' && e.branch === branch && e.goalId.startsWith(`${jobId}/`),
  );
}

function isAncestor(repoRoot: string, ancestor: string, of: string): boolean {
  try {
    runGit(repoRoot, ['merge-base', '--is-ancestor', ancestor, of]);
    return true;
  } catch {
    return false;
  }
}
