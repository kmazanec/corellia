/**
 * `open_pr` with a body a reviewer can trust. The model writes the prose; this adds
 * the review manifest computed from the pushed commits, refuses prose that carries
 * a secret value, and lets the rest be nothing but words.
 */

import type { EventStore } from '../contract/events.js';
import type { ToolImpl } from '../contract/tool.js';
import { runGit } from '../library/repo-git.js';
import { findSecretValues } from '../library/secret-values.js';
import { plainWords } from './posted-words.js';
import { buildReviewManifest } from './review-manifest.js';
import { renderReviewManifest } from './review-manifest-render.js';
import { rootGoal } from './root-goal.js';

/** GitHub refuses a longer body. The prose gives way, the manifest does not. */
const MAX_BODY_LENGTH = 65_000;

export function reviewablePr(
  openPr: ToolImpl,
  tree: { worktree: { root: string; baseSha: string; branch: string; treeId: string }; rootGoalId: string; store: EventStore; repoSlug: string },
): ToolImpl {
  return {
    def: {
      ...openPr.def,
      description: `${openPr.def.description} A review manifest (files, export changes, test cases) is computed and appended to the body, so do not write one.`,
    },
    async execute(goal, args) {
      const body = typeof args['body'] === 'string' ? args['body'] : '';
      const secret = findSecretValues(`${String(args['title'] ?? '')}\n${body}`).find((match) => match.plausible);
      if (secret !== undefined) {
        return { ok: false, output: `${openPr.def.name}: the title or body contains a secret value (${secret.kind}). Remove it.` };
      }
      const manifest = `\n\n---\n\n${await manifestSection(tree)}`;
      return openPr.execute(goal, { ...args, body: `${fitting(plainWords(body, tree.repoSlug), MAX_BODY_LENGTH - manifest.length)}${manifest}` });
    },
  };
}

function fitting(prose: string, max: number): string {
  return prose.length <= max ? prose : `${prose.slice(0, max - 1)}…`;
}

/** The commit the pull request shows: the last one pushed, whatever the worktree holds by now. */
async function pushedCommit({ worktree, store }: Parameters<typeof reviewablePr>[1]): Promise<string> {
  const pushes = await store.list({ type: 'branch-pushed' });
  const commits = pushes.flatMap((e) => (e.type === 'branch-pushed' && e.treeId === worktree.treeId ? [e.sha] : []));
  return commits.at(-1) ?? `refs/heads/${worktree.branch}`;
}

async function manifestSection(tree: Parameters<typeof reviewablePr>[1]): Promise<string> {
  try {
    // A pull request carries the whole tree, so the scope is the root's, not one leaf's.
    const scope = (await rootGoal(tree.store, tree.rootGoalId))?.scope ?? [];
    const head = runGit(tree.worktree.root, ['rev-parse', '--verify', `${await pushedCommit(tree)}^{commit}`]).trim();
    return renderReviewManifest(buildReviewManifest({ worktree: tree.worktree, scope, head }), head);
  } catch {
    // A missing summary must not pass for an empty one.
    return '## Review manifest\n\n⚠️ The manifest could not be computed. Review the full diff.';
  }
}
