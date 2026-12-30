/**
 * The reserved `log.md`: dated sections, newest first, each entry pointing at
 * the record that has the detail (ADR-035).
 *
 * Order and headings are errors, because a reader and `appendLogEntry` both
 * rely on them. An entry that points at nothing is a warning: the sentence may
 * still be true, but nobody can follow it.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { DocViolation } from './doc-routing.js';

const FILE = 'log.md';
const DATE_HEADING = /^## (\d{4}-\d{2}-\d{2})(\s|$)/;

/** A link, an ADR, a numbered iteration, a commit, a pull request, or an issue by name. */
const REFERENCE = /\]\([^)]+\)|\bADR-\d{3}\b|\biteration \d+\b|\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b|\bPR #\d+|\bissues? `[\w-]+`/i;

export function checkDocLog(docsRoot: string): { errors: DocViolation[]; warnings: DocViolation[] } {
  const path = join(docsRoot, FILE);
  if (!existsSync(path)) return { errors: [], warnings: [] };
  const lines = readFileSync(path, 'utf-8').split('\n');
  return { errors: headingErrors(lines), warnings: unreferencedEntries(lines, docsRoot) };
}

function headingErrors(lines: readonly string[]): DocViolation[] {
  const out: DocViolation[] = [];
  let previous: string | undefined;
  lines.forEach((line, i) => {
    if (!line.startsWith('## ')) return;
    const date = DATE_HEADING.exec(line)?.[1];
    if (date === undefined) {
      out.push({ file: FILE, rule: 'log-heading', detail: `line ${i + 1}: "${line}" is not a \`## YYYY-MM-DD\` heading` });
      return;
    }
    if (previous !== undefined && date > previous) {
      out.push({ file: FILE, rule: 'log-order', detail: `line ${i + 1}: ${date} comes after ${previous}; the newest date goes first` });
    }
    previous = date;
  });
  return out;
}

function unreferencedEntries(lines: readonly string[], docsRoot: string): DocViolation[] {
  return logEntries(lines)
    .filter((entry) => !REFERENCE.test(entry.text) && !namesAnIssue(entry.text, docsRoot))
    .map((entry) => ({
      file: FILE,
      rule: 'log-reference',
      detail: `line ${entry.line}: the entry points at no iteration, ADR, issue, commit, or pull request ("${entry.text.slice(0, 60)}…")`,
    }));
}

/** Top-level bullets below the first date, each with its continuation lines. */
function logEntries(lines: readonly string[]): { line: number; text: string }[] {
  const entries: { line: number; text: string }[] = [];
  let dated = false;
  let open = false;
  lines.forEach((line, i) => {
    if (line.startsWith('## ')) {
      dated = true;
      open = false;
    } else if (dated && line.startsWith('- ')) {
      entries.push({ line: i + 1, text: line.slice(2) });
      open = true;
    } else if (open && line.startsWith('  ')) {
      entries.at(-1)!.text += ` ${line.trim()}`;
    }
  });
  return entries;
}

function namesAnIssue(text: string, docsRoot: string): boolean {
  return [...text.matchAll(/`([\w-]+)`/g)].some((m) => existsSync(join(docsRoot, 'issues', `${m[1]}.md`)));
}
