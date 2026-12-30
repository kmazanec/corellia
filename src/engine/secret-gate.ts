/**
 * Keeps secret values inside the worktree. A tree leaves its worktree two ways, by
 * `push_branch` and by collection, and both ask here first.
 */

import type { ToolImpl } from '../contract/tool.js';
import { describeSecretOffenses, scanTreeForSecretValues, type SecretOffense } from '../library/secret-diff.js';

/** Why this tree must not leave its worktree, or null when it carries no secret values. */
export function secretValueRefusal(worktree: { root: string; baseSha: string }): string | null {
  let offenses: SecretOffense[];
  try {
    offenses = scanTreeForSecretValues(worktree.root, worktree.baseSha);
  } catch {
    return 'secret-value gate could not read the diff from git, so nothing may ship.';
  }
  if (offenses.length === 0) return null;
  const inHistory = offenses.some((offense) => offense.commit !== undefined)
    ? '\nA value in a commit stays in the branch history after the file is fixed. Rotate it and redo the work on a fresh branch.'
    : '';
  return `secret-value gate rejected the diff — it adds secret values.\n${describeSecretOffenses(offenses)}${inHistory}`;
}

/**
 * `push_branch` behind the gate. The check runs before the tool commits the
 * worktree's work, so a refused value never enters the branch's history.
 */
export function secretGatedPush(push: ToolImpl, worktree: { root: string; baseSha: string }): ToolImpl {
  return {
    def: {
      ...push.def,
      description: `${push.def.description} A diff that adds a secret value is refused with its file, line, and kind.`,
    },
    async execute(goal, args) {
      const refusal = secretValueRefusal(worktree);
      if (refusal !== null) return { ok: false, output: `${push.def.name}: ${refusal}` };
      return push.execute(goal, args);
    },
  };
}
