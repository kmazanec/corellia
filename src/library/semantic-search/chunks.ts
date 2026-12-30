/**
 * Cuts one file into regions worth pointing at: a declaration with the comment
 * above it, a section of a document under its heading, or a run of lines when a
 * file has neither. A region too long to embed whole is cut again, at a blank
 * line where there is one.
 *
 * A region's `key` hashes only its own text. It moves with the text, and any
 * change to the text gives it a new one.
 */

import { createHash } from 'node:crypto';
import { basename, extname } from 'node:path';
import { declaredName } from '../symbol-scan.js';

/** One region of one file: where it is, what to call it, and what it says. */
export interface Chunk {
  /** Repo-relative path. */
  path: string;
  /** 1-based first and last line, inclusive. */
  startLine: number;
  endLine: number;
  /** One line naming the region: its symbols, its heading trail, or the file. */
  label: string;
  /** What is embedded: the region's text, cut to {@link MAX_CHUNK_CHARS}. */
  text: string;
  /** The content hash of the region's whole text. */
  key: string;
}

export const MAX_CHUNK_LINES = 60;
/** About a thousand tokens: under the input limit of every common embedding model. */
export const MAX_CHUNK_CHARS = 4_000;
/** A run of declarations this short shares a region, so a list of constants is not a region per line. */
const TINY_SECTION_LINES = 3;
const MAX_LABEL_CHARS = 100;

const MARKDOWN = new Set(['.md', '.mdx', '.markdown']);
const CODE = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte',
  '.py', '.rb', '.go', '.rs', '.java', '.kt', '.cs', '.php', '.swift', '.scala',
]);

/** Lines `start`..`end` of a file as 0-based, end-exclusive indexes. */
interface Section {
  start: number;
  end: number;
  label: string;
}

export function chunkFile(path: string, content: string): Chunk[] {
  const lines = content.split('\n');
  const extension = extname(path).toLowerCase();
  const sections = MARKDOWN.has(extension)
    ? headingSections(lines)
    : CODE.has(extension)
      ? declarationSections(lines)
      : [{ start: 0, end: lines.length, label: '' }];

  return sections.flatMap((section) =>
    windowsOf(section, lines).map((window, index) =>
      toChunk(path, lines, { ...window, label: section.label || basename(path) }, index > 0),
    ),
  );
}

// ---------------------------------------------------------------------------
// Declarations
// ---------------------------------------------------------------------------

/** What precedes the first declaration (imports, a file comment), then each declaration in turn. */
function declarationSections(lines: string[]): Section[] {
  const sections: Section[] = [{ start: 0, end: lines.length, label: '' }];
  for (let index = 0; index < lines.length; index++) {
    const name = declaredName(lines[index]!);
    if (name === undefined) continue;
    const previous = sections.at(-1)!;
    const start = leadingCommentStart(lines, index, previous.start);
    if (start === previous.start) {
      // Nothing precedes this declaration but its own comment.
      previous.label = name;
      continue;
    }
    previous.end = start;
    sections.push({ start, end: lines.length, label: name });
  }
  return joinTinyRuns(sections);
}

/** The first line of the comment or decorators sitting directly on a declaration. */
function leadingCommentStart(lines: string[], declaration: number, floor: number): number {
  let start = declaration;
  while (start > floor && /^\s*(?:\/\/|\/\*|\*|#|@)/.test(lines[start - 1]!)) start--;
  return start;
}

function joinTinyRuns(sections: Section[]): Section[] {
  const joined: Section[] = [];
  let inTinyRun = false;
  for (const section of sections) {
    const isTiny = section.end - section.start <= TINY_SECTION_LINES;
    const run = joined.at(-1);
    if (isTiny && inTinyRun && run !== undefined && section.end - run.start <= MAX_CHUNK_LINES) {
      run.end = section.end;
      run.label = [run.label, section.label].filter(Boolean).join(', ');
    } else {
      joined.push({ ...section });
    }
    inTinyRun = isTiny;
  }
  return joined;
}

// ---------------------------------------------------------------------------
// Headings
// ---------------------------------------------------------------------------

/** One section per heading, labelled with the trail of headings above it. */
function headingSections(lines: string[]): Section[] {
  const sections: Section[] = [{ start: 0, end: lines.length, label: '' }];
  const trail: { level: number; title: string }[] = [];
  let fence: string | undefined;
  let hasBody = false;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const marker = /^\s{0,3}(```|~~~)/.exec(line)?.[1];
    if (marker !== undefined && (fence === undefined || fence === marker)) {
      fence = fence === undefined ? marker : undefined;
    }
    const heading = fence === undefined ? /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (heading === null) {
      hasBody ||= line.trim().length > 0;
      continue;
    }

    const level = heading[1]!.length;
    while (trail.length > 0 && trail.at(-1)!.level >= level) trail.pop();
    trail.push({ level, title: heading[2]! });
    const label = trail.map(({ title }) => title).join(' > ');

    const previous = sections.at(-1)!;
    if (hasBody) {
      previous.end = index;
      sections.push({ start: index, end: lines.length, label });
    } else {
      // A heading with nothing under it says nothing alone; it opens the next section.
      previous.label = label;
    }
    hasBody = false;
  }
  return sections;
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

type Window = Pick<Section, 'start' | 'end'>;

/** Cut a section to embeddable size, preferring the last blank line that leaves a window at least half full. */
function windowsOf(section: Section, lines: string[]): Window[] {
  const windows: Window[] = [];
  let start = section.start;
  while (start < section.end) {
    let end = start;
    let chars = 0;
    let lastBlank = -1;
    while (end < section.end && end - start < MAX_CHUNK_LINES) {
      const line = lines[end]!;
      chars += line.length + 1;
      if (chars > MAX_CHUNK_CHARS && end > start) break;
      if (line.trim().length === 0) lastBlank = end;
      end++;
    }
    if (end < section.end && lastBlank > start + (end - start) / 2) end = lastBlank + 1;
    const trimmed = trimBlankLines({ start, end }, lines);
    if (trimmed !== null) windows.push(trimmed);
    start = end;
  }
  return windows;
}

function trimBlankLines({ start, end }: Window, lines: string[]): Window | null {
  while (start < end && lines[start]!.trim().length === 0) start++;
  while (end > start && lines[end - 1]!.trim().length === 0) end--;
  return start < end ? { start, end } : null;
}

function toChunk(path: string, lines: string[], section: Section, isContinuation: boolean): Chunk {
  const label = oneLine(section.label);
  const body = lines.slice(section.start, section.end).join('\n');
  // A later piece of a long declaration does not name what it belongs to.
  const text = isContinuation ? `${label}\n${body}` : body;
  return {
    path,
    startLine: section.start + 1,
    endLine: section.end,
    label,
    text: text.slice(0, MAX_CHUNK_CHARS),
    key: createHash('sha256').update(text).digest('hex'),
  };
}

function oneLine(label: string): string {
  const flat = label.replace(/\s+/g, ' ').trim();
  return flat.length <= MAX_LABEL_CHARS ? flat : `${flat.slice(0, MAX_LABEL_CHARS - 1)}…`;
}
