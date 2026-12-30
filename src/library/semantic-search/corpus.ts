/**
 * The text a caller can search: the files git tracks in the worktree the caller
 * sees, read from disk at the moment of the search. An uncommitted edit is
 * therefore the truth for the leaf that made it, and no snapshot of an earlier
 * state exists to go stale.
 */

import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { promisify } from 'node:util';
import { scanOptionsFor } from '../secret-diff.js';
import { chunkFile, type Chunk } from './chunks.js';
import { credentialSpans, isWithheldPath } from './withheld.js';

const run = promisify(execFile);

/** Which worktree a search reads, and how far into it. */
export interface CorpusView {
  /** Absolute path of the worktree. */
  root: string;
  /**
   * Whether files git does not track yet are searchable (ignored files never
   * are). True for a tree's own worktree, where they are the leaf's new work;
   * false for an operator's checkout, where they may be private scratch.
   */
  includeUntracked: boolean;
}

export interface Corpus {
  chunks: Chunk[];
  /** Files and regions left out because they may hold a credential. */
  withheld: number;
}

/** Larger files are generated or data, not something written to be read. */
const MAX_FILE_BYTES = 512 * 1024;
const GENERATED =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|go\.sum)$|\.(?:lock|map|svg|snap)$|\.min\.(?:js|css)$/i;
const GIT_OUTPUT_LIMIT = 64 * 1024 * 1024;
const FILES_READ_AT_ONCE = 64;

/** Every searchable region under `path` (default: the whole worktree). */
export async function readCorpus(view: CorpusView, path?: string): Promise<Corpus> {
  const listed = await listFiles(view);
  const wanted = path === undefined ? listed : listed.filter((file) => isUnder(file, path));
  const files = wanted.filter((file) => !isWithheldPath(file));
  const corpus: Corpus = { chunks: [], withheld: wanted.length - files.length };

  for (let next = 0; next < files.length; next += FILES_READ_AT_ONCE) {
    const batch = files.slice(next, next + FILES_READ_AT_ONCE);
    for (const read of await Promise.all(batch.map((file) => readFileChunks(view.root, file)))) {
      corpus.chunks.push(...read.chunks);
      corpus.withheld += read.withheld;
    }
  }
  return corpus;
}

/** The regions of one file as it stands on disk; none when it is gone, binary, or not really in the worktree. */
export async function readFileChunks(root: string, path: string): Promise<Corpus> {
  const content = await readText(root, path);
  if (content === null) return { chunks: [], withheld: 0 };
  const all = chunkFile(path, content);
  const credentials = credentialSpans(content, scanOptionsFor(path));
  const chunks = all.filter(
    (chunk) => !credentials.some((span) => span.startLine <= chunk.endLine && chunk.startLine <= span.endLine),
  );
  return { chunks, withheld: all.length - chunks.length };
}

/**
 * A repo-relative directory or file from a caller's `path` argument, or null
 * when it points outside the repo. `.` and the empty string mean everything.
 */
export function normalizeCorpusPath(raw: string): string | undefined | null {
  const path = posix.normalize(raw.trim().replaceAll('\\', '/')).replace(/\/+$/, '');
  if (path === '.' || path === '') return undefined;
  return path.startsWith('..') || path.startsWith('/') ? null : path;
}

function isUnder(file: string, path: string): boolean {
  return file === path || file.startsWith(`${path}/`);
}

async function listFiles(view: CorpusView): Promise<string[]> {
  const [listed, ignoredYetTracked] = await Promise.all([
    gitFiles(view.root, ['--cached', ...(view.includeUntracked ? ['--others', '--exclude-standard'] : [])]),
    gitFiles(view.root, ['--cached', '--ignored', '--exclude-standard']),
  ]);
  const ignored = new Set(ignoredYetTracked);
  return [...new Set(listed)].filter((file) => !ignored.has(file) && !GENERATED.test(file)).sort();
}

async function gitFiles(root: string, flags: string[]): Promise<string[]> {
  const { stdout } = await run('git', ['ls-files', '-z', ...flags], {
    cwd: root,
    maxBuffer: GIT_OUTPUT_LIMIT,
  });
  return stdout.split('\0').filter((file) => file.length > 0);
}

/**
 * A file's text, or null when it is not a readable text file that really lies
 * at this path. A link is refused, whether the file itself or a directory above
 * it, because it could lead outside the repo.
 */
async function readText(root: string, path: string): Promise<string | null> {
  const full = join(root, path);
  try {
    if ((await realpath(full)) !== join(await realpath(root), path)) return null;
    const info = await stat(full);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    const content = await readFile(full, 'utf-8');
    return content.includes('\0') ? null : content;
  } catch {
    return null;
  }
}
