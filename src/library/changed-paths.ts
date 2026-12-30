/**
 * The paths a tree changed, as git names them. Gates decide by these lists, so
 * one that git could not give is an error, never a list with nothing in it.
 */

import { gitPaths, runGit } from './repo-git.js';
import { DEPENDENCY_DIRS } from './worktree-path.js';

/**
 * Every path changed since `baseSha`: in commits, which milestone rounds make as
 * they go, and in the working tree.
 */
export function pathsChangedSince(root: string, baseSha: string): string[] {
  const committed = gitPaths(root, 'diff', ...NAMES, `${baseSha}..HEAD`);
  return [...new Set([...committed.filter(isWork), ...uncommittedPaths(root)])];
}

/** Every path that differs from the last commit: edits, staged or not, and files git does not track yet. */
export function uncommittedPaths(root: string): string[] {
  const edited = gitPaths(root, 'diff', ...NAMES, hasCommit(root) ? 'HEAD' : '--cached');
  const untracked = gitPaths(root, 'ls-files', '--others', '--exclude-standard');
  return [...new Set([...edited, ...untracked].filter(isWork))];
}

/** A move changes the place it leaves as much as the place it arrives, so both are named. */
const NAMES = ['--name-only', '--no-renames', '--no-ext-diff'];

function hasCommit(root: string): boolean {
  try {
    runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return true;
  } catch (err) {
    // 1 is git's answer for a branch with no commit yet; anything else is a failure.
    if ((err as { status?: number }).status === 1) return false;
    throw err;
  }
}

/**
 * The dependency links the worktree lifecycle makes are infrastructure, not work.
 * A repo that ignores `node_modules/` does not ignore a link of that name.
 */
function isWork(path: string): boolean {
  return !DEPENDENCY_DIRS.some((dir) => path === dir || path.startsWith(`${dir}/`) || path.endsWith(`/${dir}`));
}
