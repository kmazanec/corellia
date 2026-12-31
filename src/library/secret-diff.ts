/**
 * The secret-value gate over a tree's change. It refuses a diff that adds a
 * credential's value and names each one by file, line, and kind. The value itself
 * never appears in a finding, because findings land in events and transcripts.
 *
 * Only what the change introduces counts. A value on a removed line was already in
 * the repo, so moving or re-indenting it is not a new leak.
 */

import type { CheckContext, DeterministicCheck } from '../contract/goal-type.js';
import type { Goal } from '../contract/goal.js';
import type { Artifact } from '../contract/report.js';
import { isInScope } from './checks.js';
import { isSource, isTestCode } from './file-kinds.js';
import { PLAIN_DIFF, snapshotWorkingTree } from './git-snapshot.js';
import { runGit } from './repo-git.js';
import { findSecretValues, type SecretScanOptions } from './secret-values.js';

/** Where a secret value was added, and what kind. Never the value. */
export interface SecretOffense {
  path: string;
  /** 1-based line in the new version of the file. */
  line: number;
  kind: string;
  /** The commit that carries it. Absent for work that is not committed yet. */
  commit?: string;
}

/** How a file's text is read: what an unquoted value means, and whether it is a test. */
export function scanOptionsFor(path: string): SecretScanOptions {
  return { unquotedValues: !isSource(path), testCode: isTestCode(path) };
}

/** Every secret value a unified diff introduces. Empty when the diff is clean. */
export function scanDiffForSecretValues(diff: string): SecretOffense[] {
  // A NUL makes a file binary to most tools, and two-byte text is full of them.
  // Taking them out leaves the lines, and any value in them, readable.
  const { files, removed } = parseDiff(diff.replaceAll('\0', ''));
  const offenses: SecretOffense[] = [];

  for (const file of files) {
    const added = file.added.map((line) => line.text).join('\n');
    for (const match of findSecretValues(added, scanOptionsFor(file.path))) {
      if (!match.plausible || removed.includes(added.slice(match.start, match.end))) continue;
      offenses.push({ path: file.path, line: file.added[match.line - 1]!.number, kind: match.kind });
    }
  }
  return offenses;
}

/** Every secret value in work that is not committed yet. Throws when git cannot produce the diff. */
export function uncommittedSecretValues(root: string): SecretOffense[] {
  return scanDiffForSecretValues(uncommittedDiff(root));
}

/**
 * Every secret value in the commits from `base` to `head`: in what each changes and
 * in its message. Commits are scanned one by one because a value that a later commit
 * removes still reaches the remote in the branch's history.
 *
 * Throws when git cannot produce a commit. Callers refuse in that case, since an
 * unread diff is not a clean one.
 */
export function committedSecretValues(root: string, base: string, head: string): SecretOffense[] {
  const commits = runGit(root, ['rev-list', '--reverse', '--parents', `${base}..${head}`]);
  return commits.split('\n').filter(Boolean).flatMap((line) => {
    const [commit, ...parents] = line.split(' ') as [string, ...string[]];
    return [...messageOffenses(root, commit), ...changeOffenses(root, commit, parents)].map((offense) => ({ ...offense, commit }));
  });
}

function messageOffenses(root: string, commit: string): SecretOffense[] {
  const raw = runGit(root, ['cat-file', 'commit', commit]).replaceAll('\0', '');
  const message = raw.slice(raw.indexOf('\n\n') + 2);
  return findSecretValues(message, { unquotedValues: true })
    .filter((match) => match.plausible)
    .map((match) => ({ path: 'commit message', line: match.line, kind: match.kind }));
}

/**
 * What a commit adds that its parent has not. For a merge, that is what none of
 * its parents has: the rest is scanned in the commit that wrote it.
 */
function changeOffenses(root: string, commit: string, parents: readonly string[]): SecretOffense[] {
  const patch = ['--unified=0', '--text', ...PLAIN_DIFF];
  if (parents.length < 2) return scanDiffForSecretValues(runGit(root, ['show', '--format=', ...patch, commit]));
  const [first, ...others] = parents.map((parent) => scanDiffForSecretValues(runGit(root, ['diff', ...patch, parent, commit])));
  const same = (a: SecretOffense) => (b: SecretOffense): boolean => a.path === b.path && a.line === b.line && a.kind === b.kind;
  return first!.filter((offense) => others.every((offenses) => offenses.some(same(offense))));
}

const MAX_LISTED = 20;

/** The refusal text: each offense as `<file>:<line>: <kind>`, bounded, then the remedy. */
export function describeSecretOffenses(offenses: readonly SecretOffense[]): string {
  const lines = offenses.slice(0, MAX_LISTED).map(({ path, line, kind, commit }) => {
    const where = commit === undefined ? '' : ` (in commit ${commit.slice(0, 8)})`;
    return `${path}:${line}: ${kind}${where}`;
  });
  if (offenses.length > MAX_LISTED) lines.push(`...and ${offenses.length - MAX_LISTED} more`);
  return (
    `Offending locations:\n${lines.join('\n')}\n` +
    'Replace each value with a reference to where it lives (an environment variable name or a vault path). ' +
    'If it is test data, use a value that says so, such as one containing "fake" or "example".'
  );
}

/**
 * The leaf-level form of the gate. It runs before the leaf's work is committed, while
 * the leaf can still take the value out, so a failure carries a prescription.
 */
export const noSecretValues: DeterministicCheck = {
  name: 'no-secret-values',
  async run(goal: Goal, artifact: Artifact | null, ctx?: CheckContext) {
    const offenses =
      ctx?.sandboxRoot === undefined
        ? artifactOffenses(artifact)
        : scanDiffForSecretValues(uncommittedDiff(ctx.sandboxRoot)).filter(({ path }) => isInScope(path, goal.scope));
    if (offenses.length === 0) return { ok: true, detail: 'The change adds no secret values.' };
    const detail = `The change adds secret values. ${describeSecretOffenses(offenses)}`;
    return { ok: false, detail, prescription: detail };
  },
};

/** Without a worktree there is no base to compare with: the artifact is all new. */
function artifactOffenses(artifact: Artifact | null): SecretOffense[] {
  return (artifact?.files ?? []).flatMap((file) =>
    findSecretValues(file.content, scanOptionsFor(file.path))
      .filter((match) => match.plausible)
      .map((match) => ({ path: file.path, line: match.line, kind: match.kind })),
  );
}

/** `--text` is set because a `.gitattributes` entry could otherwise hide a file as binary. */
function uncommittedDiff(root: string): string {
  return runGit(root, ['diff', '--unified=0', '--text', ...PLAIN_DIFF, 'HEAD', snapshotWorkingTree(root)]);
}

// ---------------------------------------------------------------------------
// Unified diff parsing
// ---------------------------------------------------------------------------

interface DiffFile {
  path: string;
  added: { number: number; text: string }[];
}

/**
 * Split a diff into added lines per file and all removed text. Hunk headers say how
 * many lines follow, so a content line that looks like a header stays content.
 */
function parseDiff(diff: string): { files: DiffFile[]; removed: string } {
  const files: DiffFile[] = [];
  const removed: string[] = [];
  let current: DiffFile | undefined;
  let oldLeft = 0;
  let newLeft = 0;
  let newLine = 0;

  for (const line of diff.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('+')) {
        current?.added.push({ number: newLine++, text: line.slice(1) });
        newLeft--;
      } else if (line.startsWith('-')) {
        removed.push(line.slice(1));
        oldLeft--;
      } else if (!line.startsWith('\\')) {
        newLine++;
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    if (line.startsWith('+++ ')) {
      current = { path: line.slice(4).replace(/^b\//, '').trimEnd(), added: [] };
      files.push(current);
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk !== null) {
      oldLeft = Number(hunk[1] ?? 1);
      newLine = Number(hunk[2]);
      newLeft = Number(hunk[3] ?? 1);
    }
  }
  return { files, removed: removed.join('\n') };
}
