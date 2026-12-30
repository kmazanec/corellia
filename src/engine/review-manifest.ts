/**
 * Builds the review manifest: what a tree changed since its base, read from git and
 * source text only. No model is asked, so the manifest can contradict one.
 */

import type { ReviewFile, ReviewManifest, SymbolDelta, TestDelta } from '../contract/review.js';
import { isInScope } from '../library/checks.js';
import { exportedSymbols } from '../library/exported-symbols.js';
import { isContractFile, isJsSource, isTestFile } from '../library/file-kinds.js';
import { PLAIN_DIFF, snapshotWorkingTree } from '../library/git-snapshot.js';
import { runGit } from '../library/repo-git.js';
import { testCases } from '../library/test-cases.js';

interface ChangedFile extends ReviewFile {
  /** Where the file was at the base. Differs from `path` for a rename. */
  basePath: string;
}

/** Source text of a changed file on both sides, empty where the file does not exist. */
interface Sides {
  before: string;
  after: string;
}

/**
 * Compare the tree with its base. `head` picks what "the tree" means: a commit, for
 * what a pull request shows, or by default the working tree with everything in it.
 */
export function buildReviewManifest(params: {
  worktree: { root: string; baseSha: string };
  scope: string[];
  head?: string;
}): ReviewManifest {
  const { root, baseSha } = params.worktree;
  const head = params.head ?? snapshotWorkingTree(root);
  const files = changedFiles(root, baseSha, head, params.scope);

  const symbols: SymbolDelta[] = [];
  const tests: Required<TestDelta> = { files: [], casesAdded: 0, casesRemoved: 0, removedCases: [] };
  for (const file of files) {
    if (isTestFile(file.path) || isTestFile(file.basePath)) {
      tests.files.push(file.path);
      countCases(file, readSides(root, baseSha, head, file), tests);
    } else if (isJsSource(file.path) || isJsSource(file.basePath)) {
      const delta = symbolDelta(file, readSides(root, baseSha, head, file));
      if (delta !== null) symbols.push(delta);
    }
  }

  return {
    scope: params.scope,
    scopeConforms: files.every((file) => file.inScope),
    files: files.map(({ basePath: _basePath, ...file }) => file),
    symbols,
    contracts: files.filter((file) => isContractFile(file.path) || isContractFile(file.basePath)).map((file) => file.path),
    tests,
  };
}

const STATUS: Record<string, ReviewFile['status']> = { A: 'added', D: 'deleted', R: 'renamed' };

function changedFiles(root: string, base: string, head: string, scope: string[]): ChangedFile[] {
  const counts = lineCounts(root, base, head);
  const fields = runGit(root, ['diff', '--name-status', '-z', ...PLAIN_DIFF, base, head]).split('\0');
  const files: ChangedFile[] = [];
  for (let i = 0; i + 1 < fields.length; ) {
    const letter = fields[i++]!.charAt(0);
    const basePath = fields[i++]!;
    const path = letter === 'R' ? fields[i++]! : basePath;
    files.push({
      path,
      basePath,
      status: STATUS[letter] ?? 'modified',
      additions: counts.get(path)?.additions ?? 0,
      deletions: counts.get(path)?.deletions ?? 0,
      // A rename touches both places, so both must be in scope.
      inScope: isInScope(path, scope) && isInScope(basePath, scope),
    });
  }
  return files;
}

/** Added and deleted lines by path. Git reports `-` for a binary file, which counts as zero. */
function lineCounts(root: string, base: string, head: string): Map<string, { additions: number; deletions: number }> {
  const fields = runGit(root, ['diff', '--numstat', '-z', ...PLAIN_DIFF, base, head]).split('\0');
  const counts = new Map<string, { additions: number; deletions: number }>();
  for (let i = 0; i + 1 < fields.length; ) {
    const [additions, deletions, inline] = fields[i++]!.split('\t');
    // A rename leaves the path empty here and lists the old and new paths after it.
    const path = inline !== undefined && inline !== '' ? inline : fields[(i += 2) - 1]!;
    counts.set(path, { additions: Number(additions) || 0, deletions: Number(deletions) || 0 });
  }
  return counts;
}

function readSides(root: string, base: string, head: string, file: ChangedFile): Sides {
  return {
    before: file.status === 'added' ? '' : runGit(root, ['show', `${base}:${file.basePath}`]),
    after: file.status === 'deleted' ? '' : runGit(root, ['show', `${head}:${file.path}`]),
  };
}

function symbolDelta(file: ChangedFile, sides: Sides): SymbolDelta | null {
  const before = exportedSymbols(sides.before);
  const after = exportedSymbols(sides.after);
  const added = [...after.keys()].filter((name) => !before.has(name));
  const removed = [...before.keys()].filter((name) => !after.has(name));
  const changed = [...after].filter(([name, signature]) => before.has(name) && before.get(name) !== signature).map(([name]) => name);
  if (added.length + removed.length + changed.length === 0) return null;
  return { path: file.path, added, removed, changed };
}

/**
 * Cases are compared within a file, so one that moves to another file counts as
 * removed and added. A second case with the same name elsewhere must not hide it.
 */
function countCases(file: ChangedFile, sides: Sides, tests: Required<TestDelta>): void {
  const before = isTestFile(file.basePath) ? testCases(file.basePath, sides.before) ?? [] : [];
  const after = isTestFile(file.path) ? testCases(file.path, sides.after) ?? [] : [];
  const removed = without(before, after);
  tests.casesAdded += without(after, before).length;
  tests.casesRemoved += removed.length;
  tests.removedCases.push(...removed.map((name) => ({ path: file.path, name })));
}

/** The names in `from` that `others` does not account for, one for one. */
function without(from: readonly string[], others: readonly string[]): string[] {
  const left = [...others];
  return from.filter((name) => {
    const match = left.indexOf(name);
    if (match === -1) return true;
    left.splice(match, 1);
    return false;
  });
}
