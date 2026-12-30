/**
 * The branch a revision pushes to, as the remote has it when it is about to
 * (ADR-066). Work goes on top of what is there or nowhere: a commit somebody else
 * put on it ends the run, and so does a branch that is gone, which a push would
 * bring back.
 */

import type { EventStore } from '../../contract/events.js';
import { runGit } from '../../library/repo-git.js';
import { PLAIN_DIFF } from '../../library/git-snapshot.js';
import { uncommittedPaths } from '../../library/changed-paths.js';
import { Overtaken } from '../../pull-requests/overtaken.js';
import { knownRemoteHead, remoteHead, type PushTarget } from '../git-push.js';
import type { TreeWorktree } from '../worktree.js';
import type { MergeDraft } from './base-merge.js';

const MAX_FILES_NAMED = 40;

/** Where a revision's work goes, in place of a branch of the tree's own. */
export interface RevisedBranch {
  name: string;
  /** Why nothing may be pushed to it at all, or null. */
  refusal(): Promise<string | null>;
  /** The run can no longer finish, for this reason. */
  ended(reason: Error): void;
  /** The merge of the base branch that the tree started at, to be finished and published with its work. */
  draft?: MergeDraft;
}

/** Why `sha` cannot go on top of the branch as the remote has it now, or null when it can. */
export async function whyNotOnTop(push: {
  worktreeRoot: string;
  sha: string;
  branch: string;
  remote: string;
  target: PushTarget;
  token: string;
}): Promise<Error | null> {
  const { worktreeRoot, sha, branch, remote, target, token } = push;
  const head = await remoteHead(worktreeRoot, branch, target, token);
  if (head === null) return new Error(`${branch} is gone from the remote, so there is no pull request left to revise.`);
  return head === sha || head === knownRemoteHead(worktreeRoot, branch, remote) ? null : new Overtaken(branch);
}

/** The commits that the runs of one job have put on the branch, oldest first. */
export async function pushedBy(rootGoalId: string, branch: string, store: EventStore): Promise<string[]> {
  return (await store.list({ type: 'branch-pushed' })).flatMap((e) =>
    e.type === 'branch-pushed' && e.branch === branch && e.goalId.startsWith(`${rootGoalId}/`) ? [e.sha ?? ''] : [],
  );
}

/** What the pull request does not have of the tree's work, or null when it has all of it. */
export function whatIsUnpushed(worktree: Pick<TreeWorktree, 'root' | 'branch' | 'baseSha'>, branch: string, remote: string): string | null {
  if (uncommittedPaths(worktree.root).length > 0) return 'the worktree has changes that are not committed';
  const head = runGit(worktree.root, ['rev-parse', '--verify', `refs/heads/${worktree.branch}^{commit}`]).trim();
  if (head === worktree.baseSha || head === knownRemoteHead(worktree.root, branch, remote)) return null;
  return 'the work is committed and not pushed';
}

/** The files a revision changed, for whoever has to say what it did. */
export function changedFiles(worktreeRoot: string, baseSha: string, sha: string): string {
  return runGit(worktreeRoot, ['diff', ...PLAIN_DIFF, '--stat=120', `--stat-count=${MAX_FILES_NAMED}`, baseSha, sha]).trimEnd();
}
