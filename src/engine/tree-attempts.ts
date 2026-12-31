/**
 * Names the worktree and branch of each attempt at one root goal.
 *
 * A goal can run more than once under the same id: a job requeued after its
 * worker died, or a commission run again. Earlier attempts stay on disk as
 * salvage (ADR-026), so every attempt gets its own name: the tree id for the
 * first, then `<tree id>-2`, `<tree id>-3`.
 *
 * Each worker has its own checkout, which shows only the attempts made in it. So
 * for a job from the queue, the queue's count of its claims takes part: two
 * workers never push different work to one branch.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const worktreesDir = (repoRoot: string): string => join(repoRoot, '.corellia', 'worktrees');

/** The name for the next attempt: one past every attempt that left a branch or a directory here, and no less than `queueAttempt`. */
export function nextAttemptName(repoRoot: string, treeId: string, queueAttempt = 1): string {
  const branches = execFileSync(
    'git',
    ['-C', repoRoot, 'for-each-ref', '--format=%(refname:lstrip=3)', 'refs/heads/tree/'],
    { stdio: 'pipe', encoding: 'utf-8' },
  ).split('\n');
  const taken = [...branches, ...attemptDirs(repoRoot)].map((name) => attemptNumber(treeId, name));
  const next = Math.max(queueAttempt, Math.max(0, ...taken) + 1);
  return next === 1 ? treeId : `${treeId}-${next}`;
}

/** Whether `name` is the tree id of some attempt at `treeId`. */
export function isAttemptAt(treeId: string, name: string): boolean {
  return attemptNumber(treeId, name) > 0;
}

/** The newest attempt that still has a worktree directory, or the first attempt's name when none does. */
export function latestAttemptName(repoRoot: string, treeId: string): string {
  return attemptDirs(repoRoot)
    .filter((name) => isAttemptAt(treeId, name))
    .sort((a, b) => attemptNumber(treeId, b) - attemptNumber(treeId, a))[0] ?? treeId;
}

/** Where the newest attempt that still has a worktree has it, or null when none does. */
export function latestAttemptPath(repoRoot: string, treeId: string): string | null {
  const path = join(worktreesDir(repoRoot), latestAttemptName(repoRoot, treeId));
  return existsSync(path) ? path : null;
}

function attemptDirs(repoRoot: string): string[] {
  const dir = worktreesDir(repoRoot);
  return existsSync(dir) ? readdirSync(dir) : [];
}

/** Which attempt a name belongs to; 0 when it is not an attempt at this tree. */
function attemptNumber(treeId: string, name: string): number {
  if (name === treeId) return 1;
  const suffix = name.startsWith(`${treeId}-`) ? name.slice(treeId.length + 1) : '';
  return /^\d+$/.test(suffix) ? Number(suffix) : 0;
}
