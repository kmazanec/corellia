/**
 * What a delivered intent writes about itself (ADR-034): a dated iteration
 * record with the run's evidence, its catalog row, the ADR catalog lines the
 * work left out, a log line citing the ADRs, and the source issue's next
 * lifecycle step. All of it is engine code run once, before the tree's changes
 * are committed, so the record travels with the work.
 *
 * A repo opts into iteration records by having a `docs/iterations/` directory.
 * Any other repo gets none, though an issue the work came from still moves. A
 * repo that keeps one of these documents outside itself, through a link, gets
 * nothing written at all.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { locateForWrite } from '../library/worktree-path.js';
import { appendLogEntry } from './docs-log.js';
import { deliveryStatus, oneLine, renderIterationRecord, type AdrRef, type DeliveryRecord } from './iteration-record.js';
import { recordFix, removeIssue } from './issue-updates.js';

export function recordDelivery(worktreeRoot: string, record: DeliveryRecord): void {
  if (!documentsOf(record).every((path) => locateForWrite(worktreeRoot, path).ok)) return;
  const { date, hour } = localDateHour(record.at);
  const dirName = writeIterationRecord(worktreeRoot, `${date}-${hour}`, record);
  const issueNote = settleSourceIssue(worktreeRoot, dirName, date, record);
  if (dirName === null && issueNote === '') return;

  catalogAdrs(worktreeRoot, record.adrs);
  appendLogEntry(worktreeRoot, date, logLine(dirName, record, issueNote));
}

/** Every document a delivery may write. */
function documentsOf({ sourceIssue }: DeliveryRecord): string[] {
  const catalogs = ['iterations', 'issues', 'adrs'].map((dir) => `docs/${dir}/index.md`);
  return ['docs/log.md', ...catalogs, ...(sourceIssue === null ? [] : [`docs/issues/${sourceIssue}.md`])];
}

/**
 * Write and catalog the record; returns its directory's name, or null when the
 * repo keeps no records or this intent was already recorded within the hour.
 */
function writeIterationRecord(root: string, datePrefix: string, record: DeliveryRecord): string | null {
  const iterations = join(root, 'docs', 'iterations');
  const slug = slugFromTitle(record.title);
  if (slug === '' || !existsSync(iterations)) return null;

  const dirName = `${datePrefix}-${slug}`;
  if (existsSync(join(iterations, dirName))) return null;
  mkdirSync(join(iterations, dirName));
  writeFileSync(join(iterations, dirName, 'index.md'), renderIterationRecord(record), 'utf-8');
  appendIterationRow(root, dirName, record);
  return dirName;
}

/**
 * Move the issue the work came from: resolved, which deletes it, when all of the
 * work was delivered; partially-fixed, naming what blocked, when some was not.
 * Returns the clause the log line says it with, or '' when no issue moved.
 */
function settleSourceIssue(root: string, dirName: string | null, date: string, record: DeliveryRecord): string {
  const slug = record.sourceIssue;
  if (slug === null || !existsSync(join(root, 'docs', 'issues', `${slug}.md`))) return '';

  if (record.undelivered.length === 0) {
    removeIssue(root, slug);
    return ` Resolved issue \`${slug}\`.`;
  }
  const where = dirName === null ? '' : ` in [${dirName}](../iterations/${dirName}/index.md)`;
  const remaining = record.undelivered.map((m) => oneLine(m.title)).join('; ');
  recordFix(root, slug, 'partially-fixed', `Partly delivered${where}. Remaining: ${remaining}.`, date);
  return ` Issue \`${slug}\` → partially-fixed.`;
}

// ---------------------------------------------------------------------------
// Catalogs and the log
// ---------------------------------------------------------------------------

function logLine(dirName: string | null, record: DeliveryRecord, issueNote: string): string {
  const adrs = record.adrs.map((adr) => `[${adr.id}](adrs/${adr.file})`).join(', ');
  const count = record.undelivered.length;
  return [
    `- **${oneLine(record.title)}** — ${deliveryStatus(record)}`,
    count > 0 ? `; ${count} module${count === 1 ? '' : 's'} blocked` : '',
    dirName === null ? '.' : ` ([${dirName}](iterations/${dirName}/index.md)).`,
    adrs === '' ? '' : ` Decisions: ${adrs}.`,
    issueNote,
  ].join('');
}

/** The iterations table is newest last, so the row goes after its last one. */
function appendIterationRow(root: string, dirName: string, record: DeliveryRecord): void {
  const title = oneLine(record.title).replaceAll('|', '\\|');
  insertAfterLast(
    join(root, 'docs', 'iterations', 'index.md'),
    /^\|/,
    `| [${dirName}](${dirName}/index.md) | ${title} | ${deliveryStatus(record)} |`,
  );
}

/** List any ADR the work wrote but did not add to the ADR catalog. */
function catalogAdrs(root: string, adrs: readonly AdrRef[]): void {
  const catalog = join(root, 'docs', 'adrs', 'index.md');
  for (const adr of adrs) {
    if (!existsSync(catalog) || readFileSync(catalog, 'utf-8').includes(`(${adr.file})`)) continue;
    const heading = /^#\s+(.+)$/m.exec(readFileSync(join(root, 'docs', 'adrs', adr.file), 'utf-8'))?.[1] ?? adr.id;
    insertAfterLast(catalog, /^- \[/, `- [${heading.trim()}](${adr.file})`);
  }
}

/** Insert `line` after the last line matching `pattern`. No-op when the file or a match is absent. */
function insertAfterLast(path: string, pattern: RegExp, line: string): void {
  if (!existsSync(path)) return;
  const lines = readFileSync(path, 'utf-8').split('\n');
  const last = lines.reduce((found, l, i) => (pattern.test(l) ? i : found), -1);
  if (last === -1) return;
  lines.splice(last + 1, 0, line);
  writeFileSync(path, lines.join('\n'), 'utf-8');
}

// ---------------------------------------------------------------------------
// The record's name
// ---------------------------------------------------------------------------

/** The date and hour in the process's own time zone, as the `YYYY-MM-DD-HH-slug` scheme uses them. */
function localDateHour(at: number): { date: string; hour: string } {
  const d = new Date(at);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, hour: pad(d.getHours()) };
}

function slugFromTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/[\s-]+/g, '-')
    .slice(0, 80)
    .replace(/^-+|-+$/g, '');
}
