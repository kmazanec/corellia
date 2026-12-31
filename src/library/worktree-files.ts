/** Read access to a tree's worktree for deterministic checks that inspect the project itself. */

import { readFileSync } from 'node:fs';
import { isAbsolute, normalize } from 'node:path';
import { gitPaths } from './repo-git.js';
import { locateForRead } from './worktree-path.js';

/**
 * Every project file in the worktree, repo-relative: tracked plus untracked,
 * minus what the repo ignores (so never installed dependencies or local env files).
 */
export function worktreeFiles(root: string): string[] {
  return gitPaths(root, 'ls-files', '--cached', '--others', '--exclude-standard');
}

/** The text of a repo-relative file, or null when it is absent, not a readable file, or really outside the repo. */
export function readWorktreeFile(root: string, path: string): string | null {
  const located = locateForRead(root, path);
  if (!located.ok) return null;
  try {
    return readFileSync(located.full, 'utf-8');
  } catch {
    return null;
  }
}

/** Whether `path` is a plain repo-relative path that stays inside the repo. */
export function isRepoRelativePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(path) &&
    !isAbsolute(path) &&
    normalize(path) === path &&
    !path.split('/').includes('..') &&
    !path.endsWith('/')
  );
}
