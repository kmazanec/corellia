/**
 * Size limits on what a job's log can put on the wire. What goes through here
 * was written by a model or read from a repo, so nothing about its size is
 * assumed: lines, lists of lines, and lists of anything all have a limit, and a
 * list also stops once what it holds is large, however few items that is.
 */

/** A text cut at a limit, saying so. */
export interface CappedText {
  text: string;
  /** Size of the whole text in UTF-8 bytes. */
  bytes: number;
  truncated: boolean;
}

/** The first items of a list, and how many there were. */
export interface CappedList<T> {
  items: T[];
  total: number;
}

/** The longest one-line value (a title, a path, a claim) sent whole. */
const LINE_CHARS = 1_000;
/** How many such lines a list of remarks (blockers, findings) sends. */
const MAX_LINES = 20;
/** The most characters of JSON one list sends, whatever its items are. */
const LIST_CHARS = 512 * 1024;

/** `value` cut to `maxBytes` of UTF-8, never through the middle of a character. */
export function capText(value: string, maxBytes: number): CappedText {
  const bytes = Buffer.byteLength(value);
  if (bytes <= maxBytes) return { text: value, bytes, truncated: false };
  const head = Buffer.from(value.slice(0, maxBytes)).subarray(0, maxBytes);
  return { text: new TextDecoder().decode(head, { stream: true }), bytes, truncated: true };
}

/** `value` cut to a line's length, with an ellipsis where it was cut. */
export function capLine(value: string): string {
  return value.length <= LINE_CHARS ? value : `${value.slice(0, LINE_CHARS)}…`;
}

/** Up to {@link MAX_LINES} lines, each cut to a line's length, then a count of the rest. */
export function capLines(values: readonly string[]): string[] {
  const kept = values.slice(0, MAX_LINES).map(capLine);
  return values.length > MAX_LINES ? [...kept, `… and ${values.length - MAX_LINES} more`] : kept;
}

/** The first items of a list, cut down by `cut`: at most `max`, and no more than fit in one list's share. */
export function capList<T, U>(items: readonly T[], max: number, cut: (item: T) => U): CappedList<U> {
  const kept: U[] = [];
  let room = LIST_CHARS;
  for (const item of items.slice(0, max)) {
    const small = cut(item);
    room -= JSON.stringify(small).length;
    if (room < 0) break;
    kept.push(small);
  }
  return { items: kept, total: items.length };
}
