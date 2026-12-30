import { execFileSync } from 'node:child_process';

/** The commit a fixture repo starts at, for a tree whose work is everything after it. */
export function firstCommit(root: string): string {
  return execFileSync('git', ['-C', root, 'rev-list', '--max-parents=0', 'HEAD'], { encoding: 'utf-8' }).trim();
}
