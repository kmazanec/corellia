/**
 * Merging two commits without a worktree (ADR-066).
 *
 * The merge runs in an empty repo of its own that borrows the checkout's objects. So
 * neither the checkout's git config nor any `.gitattributes` is read, and no merge
 * driver or filter that a repo names can run. The two sides are branches there, under
 * names of ours: git writes the names into the markers, where a model has to tell the
 * sides apart and nobody else's words belong.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { runGit } from '../../library/repo-git.js';
import { oneLine } from '../../triage/quoted-evidence.js';

/** What the markers call the pull request's side, and the base branch's. */
export const OURS = 'this-pull-request';
export const THEIRS = 'the-base-branch';

/** One version of a file in conflict: what both sides started from, ours, or theirs. */
export interface MergeStage {
  path: string;
  mode: string;
  blob: string;
  is: 'before' | 'ours' | 'theirs';
}

export type MergedTree =
  | { is: 'clean' }
  | {
      is: 'conflicted';
      /** The tree git left, with both sides between markers where it could not choose. */
      tree: string;
      stages: MergeStage[];
      /** What git said of each conflict, and the kind it gave it. */
      said: { kind: string; text: string }[];
    }
  /** Git could not merge them at all. */
  | { is: 'failed'; reason: string };

const MAX_REASON_CHARS = 200;

export function mergeTrees(repoRoot: string, ours: string, theirs: string): MergedTree {
  const objectDir = resolve(repoRoot, runGit(repoRoot, ['rev-parse', '--git-path', 'objects']).trim());
  const scratch = mkdtempSync(join(tmpdir(), 'corellia-merge-'));
  const git = (...args: string[]): string => runGit(scratch, ['--git-dir=.', ...args], { objectDir });
  try {
    runGit(scratch, ['init', '--quiet', '--bare', '--template=', '.']);
    git('update-ref', `refs/heads/${OURS}`, ours);
    git('update-ref', `refs/heads/${THEIRS}`, theirs);
    git('-c', 'merge.conflictStyle=diff3', 'merge-tree', '--write-tree', '-z', '--messages', OURS, THEIRS);
    return { is: 'clean' };
  } catch (err) {
    const { status, stdout, stderr } = err as { status?: number; stdout?: string; stderr?: string };
    // 1 is git's answer for a merge with conflicts; anything else is a failure.
    if (status === 1 && typeof stdout === 'string' && /^[0-9a-f]{40,64}\0/.test(stdout)) return conflicted(stdout);
    const said = (stderr ?? '').trim() || (err instanceof Error ? err.message : String(err));
    return { is: 'failed', reason: oneLine(said.split('\n')[0]!, MAX_REASON_CHARS) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const STAGES = { '1': 'before', '2': 'ours', '3': 'theirs' } as const;

/**
 * Reads `merge-tree -z`: the tree, one entry for each version of a file in conflict, an
 * empty field, and the messages, each as a count of paths, the paths, a kind, and a text.
 */
function conflicted(output: string): MergedTree {
  const [tree = '', ...fields] = output.split('\0');
  const end = fields.indexOf('');
  const stages = fields.slice(0, end).map((entry): MergeStage => {
    const [, mode, blob, stage, path] = /^(\d+) ([0-9a-f]+) ([123])\t([^]+)$/.exec(entry)!;
    return { path: path!, mode: mode!, blob: blob!, is: STAGES[stage as '1' | '2' | '3'] };
  });
  const said: { kind: string; text: string }[] = [];
  const rest = fields.slice(end + 1);
  for (let at = 0; at + 1 < rest.length; ) {
    const kind = at + 1 + Number(rest[at]);
    said.push({ kind: rest[kind] ?? '', text: (rest[kind + 1] ?? '').trim() });
    at = kind + 2;
  }
  return { is: 'conflicted', tree, stages, said: said.filter((message) => message.kind.startsWith('CONFLICT')) };
}
