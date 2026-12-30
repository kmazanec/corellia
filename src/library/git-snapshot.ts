/**
 * Reading a tree's change out of git. A gate has to see everything the tree would
 * ship: round commits, uncommitted edits, and files git does not track yet. Writing
 * the working tree out as a git tree object puts all three behind one ref that every
 * git diff mode understands, renames included, without touching the real index.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** Large enough for any reviewable diff. A larger one throws, it is not cut short. */
const MAX_GIT_OUTPUT_BYTES = 256 * 1024 * 1024;

/**
 * Run one git command in `root` and return its stdout. Throws when git fails.
 *
 * A repo's own config can name programs for git to run, so the child sees only what
 * git needs to start and none of the engine's credentials.
 */
export function readGit(root: string, args: string[], indexFile?: string): string {
  const { PATH, HOME, TMPDIR } = process.env;
  return execFileSync('git', ['-C', root, '-c', 'core.quotePath=false', ...args], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    env: {
      ...(PATH !== undefined ? { PATH } : {}),
      ...(HOME !== undefined ? { HOME } : {}),
      ...(TMPDIR !== undefined ? { TMPDIR } : {}),
      LC_ALL: 'C',
      ...(indexFile !== undefined ? { GIT_INDEX_FILE: indexFile } : {}),
    },
  });
}

/**
 * Write the working tree, untracked files included, as a tree object; return its id.
 * It stages what collecting the tree stages, by the same ignore rules, so a gate sees
 * exactly what would ship. The dependency links a worktree is given are ignored by
 * those rules.
 */
export function snapshotWorkingTree(root: string): string {
  const scratch = mkdtempSync(join(tmpdir(), 'corellia-index-'));
  try {
    const indexFile = join(scratch, 'index');
    const realIndex = resolve(root, readGit(root, ['rev-parse', '--git-path', 'index']).trim());
    // Starting from a copy keeps git's stat cache, so unchanged files are not re-read.
    if (existsSync(realIndex)) copyFileSync(realIndex, indexFile);
    readGit(root, ['add', '--all'], indexFile);
    return readGit(root, ['write-tree'], indexFile).trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Diff flags that keep the output independent of the repo's own git settings. */
export const PLAIN_DIFF = [
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--find-renames',
];
