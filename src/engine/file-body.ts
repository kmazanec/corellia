/**
 * The text that stands for a worktree file wherever one is read into an
 * artifact, a prompt or the event log. Text is itself. A binary file has
 * no text, and decoding it anyway would yield NUL characters the Postgres log
 * rejects and megabytes of noise in a prompt, so it is named by size and digest.
 * The file on disk is never touched: what is committed is the exact bytes.
 */

import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { readFileSync } from 'node:fs';

/** Past this a text file is data, and only its opening is quoted. */
const MAX_TEXT_BYTES = 512 * 1024;
const QUOTED_CHARS = 20_000;

/** The line that stands for a binary file, or null when `bytes` are text. */
export function binaryNotice(bytes: Buffer): string | null {
  return !isUtf8(bytes) || bytes.includes(0) ? `[binary file: ${describe(bytes)}]` : null;
}

/** Read one file as the text that represents it. Throws when it cannot be read. */
export function readFileBody(fullPath: string): string {
  const bytes = readFileSync(fullPath);
  const binary = binaryNotice(bytes);
  if (binary !== null) return binary;
  const text = bytes.toString('utf-8');
  return bytes.length <= MAX_TEXT_BYTES
    ? text
    : `[large file: ${describe(bytes)}; its first ${QUOTED_CHARS} characters follow]\n${text.slice(0, QUOTED_CHARS)}`;
}

function describe(bytes: Buffer): string {
  return `${bytes.length} bytes, sha256 ${createHash('sha256').update(bytes).digest('hex')}`;
}
