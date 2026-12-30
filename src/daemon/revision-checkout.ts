/**
 * Bringing an open pull request's branch into a job's checkout, for a job that
 * revises it (ADR-066). The checkout itself stays where it is: the tree starts from
 * the commit this fetches, or from the base branch merged into it when the two conflict.
 */

import type { EventStore } from '../contract/events.js';
import type { ClaimedJob } from '../contract/jobs.js';
import type { RevisePrSpec } from '../contract/pull-request.js';
import { knownRemoteHead, pushTargetFor } from '../engine/git-push.js';
import { DEFAULT_REMOTE } from '../engine/pr-boundary.js';
import { unansweredItems } from '../engine/revision/answers.js';
import { mergeBase, mergedBefore, type BaseMerge } from '../engine/revision/base-merge.js';
import { tellingOfMerge } from '../engine/revision/merge-words.js';
import { isBranchName, whyNotOurs, type PullRequestRevision } from '../engine/revision/pull-request-revision.js';
import { isAncestor } from '../library/repo-git.js';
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
  const unanswered = await unansweredItems(job.id, spec, store);
  if (unanswered.length === 0) return null;

  const { repoRoot, defaultBranch } = workspace;
  const { branch, url } = spec.pullRequest;
  const notOurs = await whyNotOurs(spec.pullRequest, { store, repoRoot, repo: job.repo, defaultBranch });
  if (notOurs !== null) throw new WorkspaceRefusal(`${url} cannot be revised: ${notOurs}`);

  const headSha = await fetchTip(claimed, workspace, branch, jobs);
  if (headSha === null) throw new WorkspaceRefusal(`${url} cannot be revised: ${job.repo} no longer has its branch, ${branch}`);
  const pushed = await pushedBefore(job.id, branch, store);
  const beforeSha = pushed.length > 0 && isAncestor(repoRoot, spec.headSha, headSha) ? spec.headSha : headSha;
  if (!unanswered.some(({ kind }) => kind === 'conflict')) return { spec, startSha: headSha, beforeSha };

  const merge = await mergeOfBase(claimed, workspace, { base: spec.pullRequest.base, headSha, pushed }, jobs);
  return { spec: tellingOfMerge(spec, merge), startSha: merge.is === 'drafted' ? merge.sha : headSha, beforeSha, merge };
}

/** What comes of merging the base branch, as the remote has it now, into the head of the pull request. */
async function mergeOfBase(
  claimed: ClaimedJob,
  workspace: JobWorkspace,
  { base, headSha, pushed }: { base: string; headSha: string; pushed: string[] },
  jobs: JobEngine,
): Promise<BaseMerge> {
  const { repoRoot } = workspace;
  const earlier = mergedBefore(repoRoot, pushed, headSha);
  if (earlier !== null) return { is: 'pushed', baseSha: earlier };
  if (!isBranchName(repoRoot, base)) return { is: 'not-possible', why: 'the base has a name that no branch can have' };
  const baseSha = await fetchTip(claimed, workspace, base, jobs);
  if (baseSha === null) return { is: 'not-possible', why: 'the repo no longer has the base branch' };
  return mergeBase(repoRoot, { headSha, baseSha, base, scope: claimed.job.input.scope });
}

/**
 * Fetch a branch, with the credential and from the place the work will be pushed back
 * to, and give the commit it is at. Null when the remote has no such branch.
 */
async function fetchTip(claimed: ClaimedJob, workspace: JobWorkspace, branch: string, jobs: JobEngine): Promise<string | null> {
  const { repo } = claimed.job;
  const { repoRoot } = workspace;
  const from = pushTargetFor({ repo: pushesToJobsRepo(claimed, workspace) ? repo : null }, repoRoot, DEFAULT_REMOTE);
  if (from === null) throw new WorkspaceRefusal(`the pull request cannot be revised: the checkout has no "${DEFAULT_REMOTE}" remote to fetch ${branch} from`);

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
      return null;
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

/** The commits an earlier run of this job put on the branch. */
async function pushedBefore(jobId: string, branch: string, store: EventStore): Promise<string[]> {
  return (await store.list({ type: 'branch-pushed' })).flatMap((e) =>
    e.type === 'branch-pushed' && e.branch === branch && e.goalId.startsWith(`${jobId}/`) ? [e.sha ?? ''] : [],
  );
}
