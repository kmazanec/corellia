/**
 * `docs/log.md` — the OKF change log: dated sections, newest first, under a
 * short introduction. New entries go at the top of their date's section; a date
 * without a section gets one in its place among the others.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DATE_HEADING = /^## (\d{4}-\d{2}-\d{2})\b/;

/** Insert `entry` under the `## <date>` heading of docs/log.md. No-op when the log is absent. */
export function appendLogEntry(root: string, date: string, entry: string): void {
  const logPath = join(root, 'docs', 'log.md');
  if (!existsSync(logPath)) return;
  const lines = readFileSync(logPath, 'utf-8').split('\n');

  const sectionDate = (line: string): string | undefined => DATE_HEADING.exec(line)?.[1];
  const own = lines.findIndex((line) => sectionDate(line) === date);
  if (own !== -1) {
    const afterHeading = lines[own + 1]?.trim() === '' ? own + 2 : own + 1;
    lines.splice(afterHeading, 0, entry);
  } else {
    const older = lines.findIndex((line) => (sectionDate(line) ?? date) < date);
    const section = [`## ${date}`, '', entry, ''];
    if (older !== -1) lines.splice(older, 0, ...section);
    else lines.splice(lines.length, 0, ...(lines.at(-1)?.trim() === '' ? [] : ['']), ...section);
  }
  writeFileSync(logPath, lines.join('\n'), 'utf-8');
}
