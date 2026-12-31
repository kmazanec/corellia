/**
 * Reading a tree's change out of git. A gate has to see everything the tree would
 * ship: round commits, uncommitted edits, and files git does not track yet. Writing
 * the working tree out as a git tree object puts all three behind one ref that every
 * git diff mode understands, renames included, without touching the real index.
 */

import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGit } from './repo-git.js';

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
    const realIndex = resolve(root, runGit(root, ['rev-parse', '--git-path', 'index']).trim());
    if (existsSync(realIndex)) copyIndex(realIndex, indexFile);
    runGit(root, ['add', '--all'], { indexFile });
    return runGit(root, ['write-tree'], { indexFile }).trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Starting from a copy keeps git's stat cache, so unchanged files are not re-read.
 * Git re-reads a file whose times are no older than the index's own, since it may
 * have been edited just after it was added. The copy keeps the index's time, or such
 * an edit would pass for no change.
 */
function copyIndex(from: string, to: string): void {
  const { atime, mtime } = statSync(from);
  copyFileSync(from, to);
  utimesSync(to, atime, mtime);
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
