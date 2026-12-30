/**
 * GOAL-TYPES.md against the registered types.
 *
 * The document has one table per kind and one row per type. Its prose is for
 * people; its grants, ladder, and `leaf_only` cells state what the engine
 * enforces, so they must match the definitions. Every message gives the row or
 * the cell to write.
 */

import type { GoalTypeDef } from '../contract/goal-type.js';
import type { Kind } from '../contract/goal.js';

const FILE = 'GOAL-TYPES.md';
const KIND_HEADING = /^### (make|learn|judge|evolve)\b/;
const TYPE_CELL = /^\*\*`([\w-]+)`\*\*\s*\(([\w-]+)/;

/** The columns this check reads, by header. Any other column is prose. */
const COLUMN = { type: 'Type (family)', grants: 'Grants', tier: 'Tier', leafOnly: 'leaf_only' } as const;

interface TypeRow {
  kind: Kind;
  name: string;
  family: string;
  cells: ReadonlyMap<string, string>;
}

interface TypeTables {
  headers: Map<Kind, string[]>;
  rows: TypeRow[];
}

/** Every disagreement between the document and `defs`, as a sentence that says what to write. */
export function checkGoalTypeDoc(markdown: string, defs: readonly GoalTypeDef[]): string[] {
  const { headers, rows } = readTypeTables(markdown);
  const registered = new Set(defs.map((def) => def.name));
  return [
    ...rows
      .filter((row) => !registered.has(row.name))
      .map((row) => `${FILE} has a row for "${row.name}" under "### ${row.kind}", but no such type is registered: remove the row or register the type`),
    ...defs.flatMap((def) => {
      const own = rows.filter((row) => row.name === def.name);
      if (own.length === 0) return [missingRow(def, headers.get(def.kind))];
      if (own.length > 1) return [`${FILE} has ${own.length} rows for "${def.name}": keep one, under "### ${def.kind}"`];
      return rowMismatches(def, own[0]!);
    }),
  ];
}

function missingRow(def: GoalTypeDef, header: readonly string[] | undefined): string {
  const columns = header ?? Object.values(COLUMN);
  const row = columns.map((column) => expectedCell(def, column) ?? '<…>').join(' | ');
  return (
    `Type "${def.name}" has no row in ${FILE}. Add this under "### ${def.kind}", ` +
    `replacing each <…> with a short description:\n    | ${row} |`
  );
}

function rowMismatches(def: GoalTypeDef, row: TypeRow): string[] {
  const out: string[] = [];
  if (row.kind !== def.kind) {
    out.push(`${FILE} lists "${def.name}" under "### ${row.kind}", but its kind is ${def.kind}: move the row under "### ${def.kind}"`);
  }
  const wrong: string[] = [
    ...(row.family === def.family ? [] : [COLUMN.type]),
    ...(sameGrants(row.cells.get(COLUMN.grants), def.grants) ? [] : [COLUMN.grants]),
    ...[COLUMN.tier, COLUMN.leafOnly].filter((column) => row.cells.get(column) !== expectedCell(def, column)),
  ];
  for (const column of wrong) {
    out.push(
      `${FILE} row "${def.name}", column "${column}", says "${row.cells.get(column) ?? ''}", ` +
        `but the registered type needs: ${expectedCell(def, column)}`,
    );
  }
  return out;
}

/** What a checked column should say for `def`; undefined for a prose column. */
function expectedCell(def: GoalTypeDef, column: string): string | undefined {
  switch (column) {
    case COLUMN.type:
      return `**\`${def.name}\`** (${def.family})`;
    case COLUMN.grants:
      return def.grants.length === 0 ? 'none' : def.grants.map((grant) => `\`${grant}\``).join(', ');
    case COLUMN.tier:
      return def.tier.ladder.join(' → ');
    case COLUMN.leafOnly:
      return def.leafOnly ? 'yes' : 'no';
    default:
      return undefined;
  }
}

/** The cell's backticked tokens are the grants, in any order; its other words are commentary. */
function sameGrants(cell: string | undefined, grants: readonly string[]): boolean {
  if (cell === undefined) return false;
  const written = [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
  if (grants.length === 0) return written.length === 0 && /^none\b/.test(cell);
  return [...new Set(written)].sort().join() === [...grants].sort().join();
}

/** The first table under each kind's heading. */
function readTypeTables(markdown: string): TypeTables {
  const headers = new Map<Kind, string[]>();
  const rows: TypeRow[] = [];
  let kind: Kind | undefined;
  for (const line of markdown.split('\n')) {
    if (/^#{1,3} /.test(line)) kind = KIND_HEADING.exec(line)?.[1] as Kind | undefined;
    if (kind === undefined || !line.startsWith('|')) continue;
    const cells = tableCells(line);
    const header = headers.get(kind);
    if (header === undefined) {
      headers.set(kind, cells);
      continue;
    }
    const named = TYPE_CELL.exec(cells[0] ?? '');
    if (named === null) continue;
    rows.push({ kind, name: named[1]!, family: named[2]!, cells: new Map(header.map((column, i) => [column, cells[i] ?? ''])) });
  }
  return { headers, rows };
}

/** A row's cells; `\|` is a literal bar inside one. */
function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}
