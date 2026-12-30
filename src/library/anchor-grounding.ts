/**
 * The author-time guard on `{ file, anchor }` acceptance criteria. Criteria are fixed
 * before the code exists, so an anchor may only be a string somebody has already
 * settled: the spec states it, or the repo contains it. Anything else is a guess at a
 * name the implementation never promised, and a correct implementation can fail it
 * forever.
 */

import type { DeterministicCheck } from '../contract/goal-type.js';
import type { Goal } from '../contract/goal.js';
import { parseAcceptanceCriteria } from './acceptance-criteria.js';
import { readGit } from './git-snapshot.js';

/** A goal's title and every string in its spec, as written rather than JSON-escaped. */
export function goalText(goal: Pick<Goal, 'title' | 'spec'>): string {
  const strings = [goal.title];
  const visit = (value: unknown): void => {
    if (typeof value === 'string') strings.push(value);
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach(visit);
  };
  visit(goal.spec);
  return strings.join('\n');
}

/**
 * Rejects criteria whose anchor is in neither the spec nor the worktree. The spec is
 * the author's own plus the commission it descends from, because a parent may have
 * paraphrased the string away. Needs a worktree, and passes without one.
 */
export const anchorsGrounded: DeterministicCheck = {
  name: 'anchors-grounded',
  async run(goal, artifact, ctx) {
    const parsed = parseAcceptanceCriteria(artifact);
    const root = ctx?.sandboxRoot;
    // A malformed checklist is `criteria-well-formed`'s finding, not a second one here.
    if (!parsed.ok || root === undefined) return { ok: true, detail: 'No anchors to ground.' };

    const spec = `${goalText(goal)}\n${(await ctx?.commissionText?.()) ?? ''}`;
    const guessed = parsed.criteria.flatMap((criterion) => {
      const check = criterion?.check;
      const anchor = typeof check === 'object' && check !== null && 'file' in check ? check.anchor : undefined;
      if (typeof anchor !== 'string' || spec.includes(anchor) || inWorktree(root, anchor)) return [];
      return [`criterion "${criterion.id}" anchor "${anchor}"`];
    });
    if (guessed.length === 0) return { ok: true, detail: 'Every anchor is in the spec or the worktree.' };

    const detail = `Anchors found in neither the spec nor the worktree: ${guessed.join('; ')}.`;
    return {
      ok: false,
      detail,
      prescription:
        `${detail} The implementation may choose another name, so each is a guess. ` +
        'Anchor on a string the spec states, or drop the anchor and assert only that the file exists, ' +
        'or check the behavior with a { script } criterion. Leave the claims as they are.',
    };
  },
};

/** Whole-word search of tracked and untracked files. A git failure is not a finding. */
function inWorktree(root: string, anchor: string): boolean {
  try {
    readGit(root, ['grep', '--quiet', '--untracked', '--fixed-strings', '--word-regexp', '-e', anchor]);
    return true;
  } catch (err) {
    return (err as { status?: number | null }).status !== 1;
  }
}
