/**
 * Merging the base branch into a pull request that conflicts with it (ADR-066).
 *
 * The merge is made before the tree opens, as a commit called the draft, and the tree
 * starts there. So what the tree changed is the resolution alone, and nothing that
 * came with the base branch is held against it. The draft has both sides of every
 * conflict in its files, so it never leaves the checkout: `merge-draft.ts` makes the
 * commit that does.
 */

import { isInScope } from '../../library/checks.js';
import { isAncestor, runGit } from '../../library/repo-git.js';
import { mergeTrees, type MergeStage } from './merge-tree.js';

/** A merge with conflicts in it, for a tree to resolve. */
export interface MergeDraft {
  is: 'drafted';
  /** The draft's own commit, whose parents are the next two. */
  sha: string;
  /** The head of the pull request's branch. */
  headSha: string;
  /** The head of the base branch. */
  baseSha: string;
  /** The name of the base branch. */
  base: string;
  /** Every version of every file in conflict. */
  stages: MergeStage[];
  /** Git's words for the conflicts it could not put between markers. */
  said: string[];
}

/** What came of merging the base branch into the pull request. */
export type BaseMerge =
  | MergeDraft
  /** An earlier run of the same job pushed the merge, of this commit of the base branch. */
  | { is: 'pushed'; baseSha: string }
  /** There is no conflict any more. */
  | { is: 'not-needed'; why: string }
  /** This work may not or cannot do it. `files` are the ones in the way, when that is the reason. */
  | { is: 'not-possible'; why: string; files?: string[] };

/** The kind git gives a conflict that it left between markers. */
const BETWEEN_MARKERS = 'CONFLICT (contents)';

/** Merge the base branch's head into the pull request's, touching no branch and no worktree. */
export function mergeBase(repoRoot: string, sides: { headSha: string; baseSha: string; base: string; scope: string[] }): BaseMerge {
  const { headSha, baseSha, base, scope } = sides;
  if (isAncestor(repoRoot, baseSha, headSha)) return { is: 'not-needed', why: 'the pull request already has everything that is on the base branch' };

  const merged = mergeTrees(repoRoot, headSha, baseSha);
  if (merged.is === 'clean') return { is: 'not-needed', why: 'the pull request merges cleanly into the base branch as it is now' };
  if (merged.is === 'failed') return { is: 'not-possible', why: `git could not merge it (${merged.reason})` };

  const { tree, stages } = merged;
  const files = (these: MergeStage[]): string[] => [...new Set(these.map(({ path }) => path))];
  const outside = files(stages.filter(({ path }) => !isInScope(path, scope)));
  if (outside.length > 0) return { is: 'not-possible', why: 'files in conflict are outside what the pull request was commissioned to change', files: outside };
  const notText = files(stages.filter((stage) => !isText(repoRoot, stage)));
  if (notText.length > 0) return { is: 'not-possible', why: 'files in conflict are not text', files: notText };

  const sha = runGit(repoRoot, ['commit-tree', tree, '-p', headSha, '-p', baseSha, '-m', 'Merge draft, with conflicts']).trim();
  return { is: 'drafted', sha, headSha, baseSha, base, stages, said: merged.said.flatMap(({ kind, text }) => (kind === BETWEEN_MARKERS ? [] : [text])) };
}

/** Git takes a file for binary by a NUL this early in it. */
const SNIFFED_CHARS = 8_000;

/** Whether a side is a file a person could merge by hand: not a link, not a submodule, not binary. */
function isText(repoRoot: string, { mode, blob }: MergeStage): boolean {
  return mode.startsWith('100') && !runGit(repoRoot, ['cat-file', 'blob', blob]).slice(0, SNIFFED_CHARS).includes('\0');
}

/** The commit of the base branch that one of these pushed commits merged in, if the branch still has it. */
export function mergedBefore(repoRoot: string, pushed: readonly string[], headSha: string): string | null {
  for (const sha of pushed) {
    const [, , base] = isAncestor(repoRoot, sha, headSha) ? runGit(repoRoot, ['rev-list', '--parents', '--max-count=1', sha]).trim().split(' ') : [];
    if (base !== undefined) return base;
  }
  return null;
}
