/**
 * Records what a tree changed, line by line, so the change can be read after the
 * worktree is gone and without asking the host it was pushed to.
 *
 * The log is kept and shown to people, and this is text the secret gate did not
 * pass on: it judges only what a change adds, while a diff also holds the lines
 * removed and the ones around them, and a tree the gate refused is recorded too.
 * So both versions of a file are searched whole, since a hunk can cut a key off
 * from the marks that make it one, and every line that may hold a credential is
 * withheld.
 */

import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { ChangeDiff, DiffOmission, FileDiff } from '../contract/review.js';
import { changedFiles, type ChangedFile } from '../library/changed-files.js';
import { isSource } from '../library/file-kinds.js';
import { PLAIN_DIFF, snapshotWorkingTree } from '../library/git-snapshot.js';
import { runGit } from '../library/repo-git.js';
import { scanOptionsFor } from '../library/secret-diff.js';
import { credentialSpans, isWithheldPath } from '../library/semantic-search/withheld.js';
import { readHunks, type DiffLine } from '../library/unified-diff.js';
import { reviewFile } from './review-manifest.js';

/** The most characters recorded of one line, one file's diff, and one tree's. */
const LINE_MAX = 1_000;
const FILE_MAX = 32 * 1024;
const TREE_MAX = 256 * 1024;
/** The most files listed, each with a diff or the reason it has none. */
const MAX_FILES = 200;
/** The largest file, on either side, that is read. */
const READ_MAX_BYTES = 2 * 1024 * 1024;

const WITHHELD = '[withheld: this line may hold a credential]';

type Recorded = Pick<FileDiff, 'patch' | 'cut'> | { omitted: DiffOmission };

/** The working tree, everything in it included, against the commit the tree started from. */
export function buildChangeDiff({ worktree: { root, baseSha }, scope }: { worktree: { root: string; baseSha: string }; scope: string[] }): ChangeDiff {
  const head = snapshotWorkingTree(root);
  const changed = changedFiles(root, baseSha, head);
  const listed = changed.slice(0, MAX_FILES);
  const sizes = blobSizes(root, listed);
  let room = TREE_MAX;
  const files = listed.map((file): FileDiff => {
    const recorded = omissionOf(file, sizes) ?? linesOf(root, { base: baseSha, head }, file, Math.min(room, FILE_MAX));
    if ('patch' in recorded) room -= recorded.patch?.length ?? 0;
    return { ...reviewFile(file, scope), ...(file.basePath === file.path ? {} : { from: file.basePath }), ...recorded };
  });
  return { files, total: changed.length };
}

/** Append {@link buildChangeDiff} to the log. The run is over by now, so a diff that cannot be built is reported and costs nothing else. */
export async function recordChangeDiff(params: {
  goal: Goal;
  worktree: { root: string; baseSha: string; treeId: string };
  store: EventStore;
  now: () => number;
}): Promise<void> {
  const { goal, worktree, store, now } = params;
  try {
    const diff = buildChangeDiff({ worktree, scope: goal.scope });
    if (diff.total === 0) return;
    await store.append({ type: 'diff-recorded', at: now(), goalId: goal.id, treeId: worktree.treeId, diff });
  } catch (err) {
    console.warn(`[corellia] could not record the diff of ${goal.id}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Why a file is not read at all, or null when it may be. */
function omissionOf(file: ChangedFile, sizes: ReadonlyMap<string, number>): { omitted: DiffOmission } | null {
  if (isCredentialFile(file.path) || isCredentialFile(file.basePath)) return { omitted: 'credential-file' };
  const sides = sidesOf(file).map((id) => sizes.get(id));
  if (sides.some((size) => size === undefined)) return { omitted: 'unreadable' };
  if (sides.every((size) => size! <= READ_MAX_BYTES)) return null;
  return { omitted: file.binary ? 'binary' : 'file-too-large' };
}

/** A file whose every line is suspect. Code and prose only about credentials are named the same way, and are judged line by line instead. */
function isCredentialFile(path: string): boolean {
  return isWithheldPath(path) && !isSource(path) && !/\.mdx?$/i.test(path);
}

/** The file's hunks, with nothing in them that may be a credential, and no more than `max` characters. */
function linesOf(root: string, { base, head }: { base: string; head: string }, file: ChangedFile, max: number): Recorded {
  let before: string;
  let after: string;
  let diff: string;
  try {
    [before, after] = [file.before, file.after].map((id) => (id === null ? '' : runGit(root, ['cat-file', 'blob', id]))) as [string, string];
    // Judged by content: a `.gitattributes` entry could call any file binary, and hide it.
    if (before.includes('\0') || after.includes('\0')) return { omitted: 'binary' };
    const paths = [...new Set([file.basePath, file.path])];
    diff = runGit(root, ['--literal-pathspecs', 'diff', '--unified=3', '--text', ...PLAIN_DIFF, base, head, '--', ...paths]);
  } catch {
    return { omitted: 'unreadable' };
  }
  const secretBefore = credentialLines(before, file.basePath);
  const secretAfter = credentialLines(after, file.path);
  const mayBeSecret = (line: DiffLine) => secretBefore.has(line.before ?? 0) || secretAfter.has(line.after ?? 0);
  const lines = readHunks(diff).flatMap((hunk) => [
    hunk.header,
    ...hunk.lines.map((line) => (line.sign === '\\' ? `\\ ${line.text}` : `${line.sign}${mayBeSecret(line) ? WITHHELD : shortLine(line.text)}`)),
  ]);
  return fitting(lines, max);
}

/** As many of the lines as fit, saying so when that is not all of them. */
function fitting(lines: readonly string[], max: number): Recorded {
  let length = 0;
  const end = lines.findIndex((line) => (length += line.length + 1) > max);
  if (end === -1) return { patch: lines.join('\n') };
  // A hunk's header with none of its lines says nothing.
  const kept = lines.slice(0, lines[end - 1]?.startsWith('@@') ? end - 1 : end);
  return kept.length === 0 ? { omitted: 'record-full' } : { patch: kept.join('\n'), cut: true };
}

function shortLine(text: string): string {
  return text.length <= LINE_MAX ? text : `${text.slice(0, LINE_MAX)}… [${text.length - LINE_MAX} more characters]`;
}

/** The numbers of the lines that hold any part of something shaped like a credential. */
function credentialLines(content: string, path: string): Set<number> {
  const lines = new Set<number>();
  for (const { startLine, endLine } of credentialSpans(content, scanOptionsFor(path))) {
    for (let line = startLine; line <= endLine; line++) lines.add(line);
  }
  return lines;
}

/** The size of every blob the files name. One git cannot find, or that is not a file's content, is left out. */
function blobSizes(root: string, files: readonly ChangedFile[]): Map<string, number> {
  const ids = [...new Set(files.flatMap(sidesOf))];
  if (ids.length === 0) return new Map();
  const answers = runGit(root, ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { input: `${ids.join('\n')}\n` });
  return new Map(
    answers.split('\n').flatMap((line) => {
      const [id, type, size] = line.split(' ');
      return type === 'blob' ? [[id!, Number(size)] as const] : [];
    }),
  );
}

function sidesOf({ before, after }: ChangedFile): string[] {
  return [before, after].filter((id) => id !== null);
}
