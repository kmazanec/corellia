/**
 * Whether a value is really written in a text. Two questions rest on this: does
 * the cited passage state the value, and does the product contain it. Both are
 * answered by reading, never by asking a model.
 *
 * Numbers compare by value, so `$15,750`, `15750` and `15_750` are the same
 * number; everything else must appear literally, as a whole word.
 */

/** Digits split into groups of three by a comma, underscore, apostrophe or thin/non-breaking space. */
const GROUPED_DIGITS = /(\d)[,_'\u00a0\u2009\u202f](?=\d{3}(?!\d))/g;
const NUMBER = /(?<![\p{L}\d_.])-?\d+(?:\.\d+)?/gu;
const PLAIN_AMOUNT = /^[$€£¥]?\s*(-?\d+(?:\.\d+)?)\s*(%?)$/u;

/** Whether `passage` appears in `text`, treating any run of whitespace as one space. */
export function passageAppears(text: string, passage: string): boolean {
  const wanted = collapse(passage);
  return wanted.length > 0 && collapse(text).includes(wanted);
}

/** Whether `text` states `value`. */
export function statesValue(text: string, value: string): boolean {
  const amount = parseAmount(value);
  if (amount === null) return statesLiteral(text, value);
  return numbersIn(text).some((n) => sameNumber(n, amount.number));
}

/**
 * Whether source code or data carries `value`. As {@link statesValue}, and a
 * percentage may also be written as a fraction (`7.65%` as `0.0765`).
 */
export function carriesValue(text: string, value: string): boolean {
  if (statesValue(text, value)) return true;
  const amount = parseAmount(value);
  return amount !== null && amount.percent && numbersIn(text).some((n) => sameNumber(n, amount.number / 100));
}

function parseAmount(value: string): { number: number; percent: boolean } | null {
  const match = PLAIN_AMOUNT.exec(ungroup(value.trim()));
  return match === null ? null : { number: Number(match[1]), percent: match[2] === '%' };
}

function numbersIn(text: string): number[] {
  return (ungroup(text).match(NUMBER) ?? []).map(Number);
}

function sameNumber(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.abs(b) * 1e-12;
}

function ungroup(text: string): string {
  return text.replace(GROUPED_DIGITS, '$1');
}

/** A literal match not embedded in a longer word or number. */
function statesLiteral(text: string, value: string): boolean {
  const haystack = collapse(text);
  const needle = collapse(value);
  if (needle.length === 0) return false;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    if (!joins(haystack[at - 1], needle[0]) && !joins(needle.at(-1), haystack[at + needle.length])) return true;
  }
  return false;
}

function joins(left: string | undefined, right: string | undefined): boolean {
  return left !== undefined && right !== undefined && /[\p{L}\p{N}_]/u.test(left) && /[\p{L}\p{N}_]/u.test(right);
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
