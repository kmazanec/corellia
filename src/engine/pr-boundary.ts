/**
 * The tools a tree has for putting its work in front of reviewers (ADR-025). A tree
 * that delivers new work pushes a branch of its own and opens a pull request. One
 * that revises a pull request pushes to that one's branch and answers its reviewers,
 * and has no way to open another (ADR-066).
 */

import type { EventStore } from '../contract/events.js';
import type { ToolImpl } from '../contract/tool.js';
import type { SandboxConfig } from './assembly.js';
import { operatorGitToken } from './git-token.js';
import { onePerJob } from './job-pull-request.js';
import { openPrTool, pushBranchTool, realFetchTransport } from './pr-tools.js';
import { reviewablePr } from './reviewable-pr.js';
import { answerReviewTool } from './revision/answer-review.js';
import { whyNotOurs } from './revision/pull-request-revision.js';
import type { TreeWorktree } from './worktree.js';

export const DEFAULT_REMOTE = 'origin';

/** What the tools are bound to. */
interface BoundTree {
  config: Pick<SandboxConfig, 'prBoundary' | 'revision' | 'queueAttempt'>;
  worktree: TreeWorktree;
  store: EventStore;
  now: () => number;
  /** The tree cannot finish any more, for this reason. */
  ended: (reason: Error) => void;
}

/** Empty when nothing says where the repo's pull requests are. */
export function prBoundaryTools(tree: BoundTree): ToolImpl[] {
  const { prBoundary, revision } = tree.config;
  if (prBoundary === undefined) return [];
  return revision === undefined ? deliveringTools(tree, prBoundary) : revisingTools(tree, prBoundary, revision);
}

type Boundary = NonNullable<SandboxConfig['prBoundary']>;

function deliveringTools({ config, worktree, store }: BoundTree, boundary: Boundary): ToolImpl[] {
  const { branch, treeId, goalId: rootGoalId } = worktree;
  const openPr = reviewablePr(openPrTool({ ...boundary, branch, treeId, store }), { worktree, rootGoalId, store });
  return [
    pushBranchTool({ ...boundary, ...pushedFrom(worktree), store }),
    config.queueAttempt === undefined ? openPr : onePerJob(openPr, { rootGoalId, treeId, store }),
  ];
}

function revisingTools(tree: BoundTree, boundary: Boundary, revision: NonNullable<SandboxConfig['revision']>): ToolImpl[] {
  const { worktree, store, now, ended } = tree;
  const { merge, spec: { pullRequest } } = revision;
  const refusal = (): Promise<string | null> =>
    whyNotOurs(pullRequest, { store, repoRoot: worktree.repoRoot, repo: boundary.repoSlug, defaultBranch: boundary.defaultBranch });
  return [
    pushBranchTool({
      ...boundary,
      ...pushedFrom(worktree),
      store,
      revises: { name: pullRequest.branch, refusal, ended, ...(merge?.is === 'drafted' ? { draft: merge } : {}) },
    }),
    answerReviewTool({
      revision,
      refusal,
      worktree,
      remote: boundary.remote ?? DEFAULT_REMOTE,
      repoSlug: boundary.repoSlug,
      factoryRepoSlug: boundary.factoryRepoSlug,
      store,
      gitToken: boundary.gitToken ?? operatorGitToken(),
      fetchTransport: boundary.fetchTransport ?? realFetchTransport,
      now,
    }),
  ];
}

const pushedFrom = ({ root, baseSha, branch, treeId }: TreeWorktree) => ({ worktreeRoot: root, baseSha, branch, treeId });
