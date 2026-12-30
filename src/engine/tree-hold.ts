/**
 * Marks a tree's worktree as in use, so no other run cleans it up.
 *
 * A tree that has just opened is clean and sits on the current commit, which is
 * exactly what a finished, merged tree looks like. Without a mark, the reaper of
 * a second run on the same repo would delete it. The mark is git's own worktree
 * lock, whose reason records when the run must be over: one that dies without
 * releasing its hold stops protecting the worktree then.
 */

import { execFileSync } from 'node:child_process';

const REASON_PREFIX = 'corellia-tree-live-until=';

/** Finalizing a tree (its last judge, the commit) may run past the deadline by this much. */
const FINALIZE_GRACE_MS = 30 * 60_000;

/** `git worktree add` arguments that create a worktree already held until its tree's deadline (ADR-046). */
export function holdArgs(treeDeadlineMs: number): string[] {
  return ['--lock', '--reason', `${REASON_PREFIX}${Math.ceil(treeDeadlineMs + FINALIZE_GRACE_MS)}`];
}

/** Release a hold. Safe on a worktree that is not held or no longer exists. */
export function releaseTree(repoRoot: string, worktreePath: string): void {
  try {
    execFileSync('git', ['-C', repoRoot, 'worktree', 'unlock', worktreePath], { stdio: 'pipe' });
  } catch {
    // Not locked, or already gone.
  }
}

/** Whether a lock reason still protects its worktree. A lock the factory did not write always does. */
export function isHeld(lockReason: string | undefined, nowMs: number): boolean {
  if (lockReason === undefined) return false;
  if (!lockReason.startsWith(REASON_PREFIX)) return true;
  return nowMs < Number(lockReason.slice(REASON_PREFIX.length));
}
