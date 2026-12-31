/**
 * Keeps secret values inside the worktree. A tree leaves its worktree two ways, by
 * `push_branch` and by collection, and both ask here first.
 */

import {
  committedSecretValues,
  describeSecretOffenses,
  uncommittedSecretValues,
  type SecretOffense,
} from '../library/secret-diff.js';

/** Why the worktree's uncommitted work must not be committed, or null. Asked first, so a refused value never enters the branch's history. */
export function uncommittedSecretRefusal(root: string): string | null {
  return refusal(() => uncommittedSecretValues(root));
}

/** Why the commits from `base` to `head` must not be pushed, or null when they carry no secret values. */
export function committedSecretRefusal(root: string, base: string, head: string): string | null {
  return refusal(() => committedSecretValues(root, base, head));
}

/** Why this tree must not leave its worktree, committed or not, or null when it carries no secret values. */
export function secretValueRefusal(worktree: { root: string; baseSha: string }): string | null {
  const { root, baseSha } = worktree;
  return refusal(() => [...uncommittedSecretValues(root), ...committedSecretValues(root, baseSha, 'HEAD')]);
}

function refusal(scan: () => SecretOffense[]): string | null {
  let offenses: SecretOffense[];
  try {
    offenses = scan();
  } catch {
    return 'secret-value gate could not read the diff from git, so nothing may ship.';
  }
  if (offenses.length === 0) return null;
  const inHistory = offenses.some((offense) => offense.commit !== undefined)
    ? '\nA value in a commit stays in the branch history after the file is fixed. Rotate it and redo the work on a fresh branch.'
    : '';
  return `secret-value gate rejected the diff — it adds secret values.\n${describeSecretOffenses(offenses)}${inHistory}`;
}
