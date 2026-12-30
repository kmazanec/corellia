/**
 * The pull request a tree revises (ADR-066), and the rule on which ones it may be.
 *
 * A revision pushes to a branch it did not make. So the branch has to be one that
 * the log says the factory opened this pull request from, and never one that work
 * reaches by review. It is asked when the checkout is made ready, and again on every push.
 */

import { runGit } from '../../library/repo-git.js';
import type { EventStore } from '../../contract/events.js';
import type { PullRequestRef, RevisePrSpec } from '../../contract/pull-request.js';
import { parsePullRequestUrl } from '../../pull-requests/record.js';
import type { BaseMerge } from './base-merge.js';

/** What a tree is told about the pull request it revises. */
export interface PullRequestRevision {
  /** What the job was given, where a conflict says what came of merging the base branch. */
  spec: RevisePrSpec;
  /** Where the tree starts: the head of the pull request's branch when the checkout was made ready, or a merge draft on top of it. */
  startSha: string;
  /**
   * The commit that shows how things were before this revision. It is the head of
   * the pull request's branch, unless an earlier run of the same job pushed work of
   * its own there.
   */
  beforeSha: string;
  /** Present when there is a conflict to deal with. */
  merge?: BaseMerge;
}

/**
 * Why the factory may not push to this pull request's branch, or null when it may.
 * The repo's name can have changed since the url was logged, so a name that differs says
 * nothing: `still-open.ts` asks GitHub whether the repo has this pull request.
 */
export async function whyNotOurs(
  { url, number, branch, base }: PullRequestRef,
  known: { store: EventStore; repoRoot: string; defaultBranch?: string | undefined },
): Promise<string | null> {
  if (parsePullRequestUrl(url)?.number !== number) return `${url} is not the address of pull request #${number}`;
  if (!isBranchName(known.repoRoot, branch)) return `${JSON.stringify(branch)} is not a branch name`;
  if (branch === (known.defaultBranch ?? originHead(known.repoRoot))) return `${branch} is the repo's default branch, which changes only by review`;
  if (branch === base) return `${branch} is the branch ${url} is to be merged into`;
  const opened = await known.store.list({ type: 'pr-opened' });
  if (opened.some((e) => e.type === 'pr-opened' && e.url === url && e.branch === branch)) return null;
  return `the log does not say that the factory opened ${url} from ${branch}`;
}

/** The name goes into a refspec, where a `:` or a `*` would mean something. */
export function isBranchName(repoRoot: string, branch: string): boolean {
  try {
    runGit(repoRoot, ['check-ref-format', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

/** The default branch as the checkout's clone recorded it, or null when it did not. */
function originHead(repoRoot: string): string | null {
  try {
    return runGit(repoRoot, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']).trim().replace(/^refs\/remotes\/origin\//, '');
  } catch {
    return null;
  }
}
