/**
 * The hunks of one file's unified diff, line by line. Pure text in and out: the
 * engine reads git's output with it, and the console what the engine recorded.
 */

export interface DiffLine {
  /** `+` added, `-` removed, a space for a line on both sides, `\` for git's remark on the line above. */
  sign: '+' | '-' | ' ' | '\\';
  text: string;
  /** 1-based line in the file before the change. Absent on an added line. */
  before?: number;
  /** 1-based line in the file after it. Absent on a removed line. */
  after?: number;
}

export interface Hunk {
  /** `@@ -1,4 +1,6 @@`, without the line of the file git may put after it. */
  header: string;
  lines: DiffLine[];
}

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * Every hunk in `diff`. A hunk's header says how many lines follow it, so a line
 * of the file that looks like a header is still a line of the file. A diff that
 * was cut short gives the lines it has.
 */
export function readHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  let before = 0;
  let after = 0;
  let beforeLeft = 0;
  let afterLeft = 0;
  for (const line of diff.split('\n')) {
    const lines = hunks.at(-1)?.lines;
    if (line.startsWith('\\')) {
      lines?.push({ sign: '\\', text: line.slice(1).trim() });
    } else if (lines === undefined || beforeLeft + afterLeft <= 0) {
      const header = HEADER.exec(line);
      if (header === null) continue;
      before = Number(header[1]);
      beforeLeft = Number(header[2] ?? 1);
      after = Number(header[3]);
      afterLeft = Number(header[4] ?? 1);
      hunks.push({ header: header[0], lines: [] });
    } else if (line.startsWith('+')) {
      lines.push({ sign: '+', text: line.slice(1), after: after++ });
      afterLeft--;
    } else if (line.startsWith('-')) {
      lines.push({ sign: '-', text: line.slice(1), before: before++ });
      beforeLeft--;
    } else {
      // Git can be set to write an unchanged empty line without its space.
      lines.push({ sign: ' ', text: line.slice(1), before: before++, after: after++ });
      beforeLeft--;
      afterLeft--;
    }
  }
  return hunks;
}
