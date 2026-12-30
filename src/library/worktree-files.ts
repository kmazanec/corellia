/** Read access to a tree's worktree for deterministic checks that inspect the project itself. */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';

/**
 * Every project file in the worktree, repo-relative: tracked plus untracked,
 * minus what the repo ignores (so never installed dependencies or local env files).
 */
export function worktreeFiles(root: string): string[] {
  return execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    // A leaf can edit the repo's git config, and config can name commands git runs.
    env: { PATH: process.env['PATH'], HOME: process.env['HOME'] },
    encoding: 'utf-8',
    stdio: 'pipe',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
}

/** The text of a repo-relative file, or null when it is absent or not a readable file. */
export function readWorktreeFile(root: string, path: string): string | null {
  try {
    return readFileSync(join(root, path), 'utf-8');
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
