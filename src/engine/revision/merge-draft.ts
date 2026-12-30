/**
 * From a merge draft to the commit that is published (ADR-066). The draft holds both
 * sides of each conflict between markers, so nothing goes out while one is left, and
 * what goes out is a merge commit of its own: the finished files, on top of the pull
 * request's head and the base branch's. The draft is in its history nowhere.
 */

import { existsSync } from 'node:fs';

import { gitPaths, isAncestor, runGit } from '../../library/repo-git.js';
import type { TreeWorktree } from '../worktree.js';
import type { MergeDraft } from './base-merge.js';
import { OURS, THEIRS } from './merge-tree.js';

/** How many places a refusal names. */
const MAX_PLACES = 20;

/** A line git may have put there: a marker of any size with or without a label. `=======` alone also underlines a heading. */
const MARKER = /^(?:(?:<{7,}|>{7,}|\|{7,})(?: .*)?|={7})$/;
/** A marker that only this merge writes. With a rename the file's name follows the label. */
const OUR_MARKER = new RegExp(`^(?:<{7,} ${OURS}|>{7,} ${THEIRS})(?::.*)?$`);
/** The name git gives a side of a conflict that cannot have its own. */
const GIT_MADE_NAME = new RegExp(`~(?:${OURS}|${THEIRS})(?:_\\d+)?$`);

/** What to publish for the work at `tip`, or why it cannot go out yet. */
export type Publishable =
  | { refusal: string }
  | {
      sha: string;
      /** The commit to compare it with, until the pull request has the merge. */
      since?: string;
    };

/**
 * The commit to publish. The first is the merge itself, made here from the files at
 * `tip`; once the tree's branch is on that, its own commits go on top as they are.
 */
export function publishable(root: string, tip: string, draft: MergeDraft, to: { branch: string; head: string | null }): Publishable {
  const left = leftToResolve(root, tip, draft);
  if (left.length > 0) {
    const more = left.length > MAX_PLACES ? `\n...and ${left.length - MAX_PLACES} more` : '';
    return { refusal: `the merge of the base branch is not finished. Resolve what is left of it:\n${left.slice(0, MAX_PLACES).join('\n')}${more}` };
  }
  const sha = isAncestor(root, draft.sha, tip) ? mergeCommit(root, tip, draft, to.branch) : tip;
  const isThere = to.head !== null && isAncestor(root, draft.baseSha, to.head);
  return { sha, ...(isThere ? {} : { since: draft.sha }) };
}

/** Where the files at `sha` still have what git left for somebody to resolve, as `file:line` where it is a line. */
function leftToResolve(root: string, sha: string, draft: MergeDraft): string[] {
  const inConflict = new Set(draft.stages.map(({ path }) => path));
  const changed = gitPaths(root, 'diff', '--name-only', '--no-renames', '--no-ext-diff', draft.sha, sha);
  const files = blobsAt(root, sha, [...new Set([...inConflict, ...changed])]);
  return [...files].flatMap(([path, blob]) => {
    const name = JSON.stringify(path);
    if (GIT_MADE_NAME.test(path) && inConflict.has(path)) return [`${name}: git made this file for one side of a conflict. Move what is needed from it to where it belongs, and delete it.`];
    return markersIn(textOf(root, blob), inConflict.has(path) ? sidesOf(root, path, draft) : null).map(({ line, text }) => `${name}:${line}: ${text.slice(0, 40)}`);
  });
}

/** The versions of one file that were merged. */
interface Sides {
  before: string;
  ours: string;
  theirs: string;
}

function sidesOf(root: string, path: string, { stages }: MergeDraft): Sides {
  const text = (is: keyof Sides): string => {
    const stage = stages.find((candidate) => candidate.path === path && candidate.is === is);
    return stage === undefined ? '' : textOf(root, stage.blob);
  };
  return { before: text('before'), ours: text('ours'), theirs: text('theirs') };
}

/**
 * The marker lines of a file. A file that was in conflict may have had lines that look
 * like markers on its own account, in a page about git or under a heading, so there a
 * line counts only when the file has more of it than its two sides bring together. In
 * any other file only the markers of this merge count.
 */
function markersIn(text: string, sides: Sides | null): { line: number; text: string }[] {
  const found = linesOf(text).flatMap((line, index) => ((sides === null ? OUR_MARKER : MARKER).test(line) ? [{ line: index + 1, text: line }] : []));
  if (sides === null || found.length === 0) return found;
  return found.filter(({ text: marker }) => {
    const [inOurs, inTheirs] = [times(marker, sides.ours), times(marker, sides.theirs)];
    return times(marker, text) > Math.max(inOurs, inTheirs, inOurs + inTheirs - times(marker, sides.before));
  });
}

const times = (line: string, text: string): number => linesOf(text).filter((other) => other === line).length;
const linesOf = (text: string): string[] => text.split(/\r?\n/);
const textOf = (root: string, blob: string): string => runGit(root, ['cat-file', 'blob', blob]);

/** The content of each of these paths that is a file at `sha`. */
function blobsAt(root: string, sha: string, paths: readonly string[]): Map<string, string> {
  if (paths.length === 0) return new Map();
  const entries = runGit(root, ['--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree', sha, '--', ...paths]).split('\0').filter(Boolean);
  return new Map(
    entries.flatMap((entry) => {
      const [, type, blob, path] = /^\d+ (\w+) ([0-9a-f]+)\t([^]+)$/.exec(entry)!;
      return type === 'blob' ? [[path!, blob!] as const] : [];
    }),
  );
}

function mergeCommit(root: string, tip: string, { headSha, baseSha, base }: MergeDraft, branch: string): string {
  const message = `Merge branch '${base}' into ${branch}`;
  return runGit(root, ['commit-tree', ...signing(root), `${tip}^{tree}`, '-p', headSha, '-p', baseSha, '-m', message]).trim();
}

/** `git commit` signs when the config says so, and `git commit-tree` only when told to. */
function signing(root: string): string[] {
  return runGit(root, ['config', '--type=bool', '--default=false', '--get', 'commit.gpgSign']).trim() === 'true' ? ['-S'] : [];
}

/** Put the tree's branch on the commit about to be published for `tip`. Fails when the branch has moved on. */
export function moveOnto(root: string, branch: string, { sha, tip }: { sha: string; tip: string }): void {
  if (sha !== tip) runGit(root, ['update-ref', `refs/heads/${branch}`, sha, tip]);
}

/**
 * Leave no draft behind a tree that is gone and never resolved it: a branch nobody
 * pushed is taken for unfinished work, which keeps the whole checkout.
 */
export function forgetDraft({ repoRoot, root, branch }: Pick<TreeWorktree, 'repoRoot' | 'root' | 'branch'>, draft: MergeDraft): void {
  if (existsSync(root)) return;
  try {
    runGit(repoRoot, ['update-ref', `refs/heads/${branch}`, draft.headSha, draft.sha]);
  } catch {
    // The branch is on the tree's own work.
  }
}
