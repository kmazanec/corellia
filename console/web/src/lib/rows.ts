/** Lists of form rows, each with a key that stays its own while others come and go. */

interface Keyed {
  key: number;
}

export const nextKey = (rows: readonly Keyed[]): number => 1 + Math.max(0, ...rows.map((row) => row.key));
export const replace = <T extends Keyed>(rows: readonly T[], next: T): T[] => rows.map((row) => (row.key === next.key ? next : row));
export const without = <T extends Keyed>(rows: readonly T[], gone: T): T[] => rows.filter((row) => row.key !== gone.key);

/** The lines of `text` with something on them. */
export function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}
