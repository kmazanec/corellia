/** Dollar amounts people type and read: caps, ceilings, and what is left under them. */

/** Exact to the cent, or to the hundredth of one when there is less than a cent to show. */
export function dollars(amount: number): string {
  const digits = amount > 0 && amount < 0.01 ? 4 : 2;
  return amount.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
}

const AMOUNT = /^\$?\s*(\d+|\d{1,3}(?:,\d{3})+)?(\.\d+)?$/;

/** A typed amount, or what is wrong with it. */
export function parseDollars(text: string, { max, zero }: { max: number; zero: boolean }): { usd: number } | { error: string } {
  const [match, whole, cents] = AMOUNT.exec(text.trim()) ?? [];
  if (match === undefined || (whole === undefined && cents === undefined)) return { error: 'Write an amount in dollars, such as 250 or 12.50.' };
  const usd = Number(`${(whole ?? '0').replaceAll(',', '')}${cents ?? ''}`);
  if (usd > max) return { error: `At most ${dollars(max)}.` };
  if (usd === 0 && !zero) return { error: 'More than $0.' };
  return { usd };
}

/** A typed percentage, to a hundredth of one, or what is wrong with it. */
export function parsePercent(text: string, { max }: { max: number }): { percent: number } | { error: string } {
  const trimmed = text.trim().replace(/\s*%$/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return { error: 'Write a percentage, such as 20 or 12.5.' };
  const percent = Number(trimmed);
  return percent > max ? { error: `At most ${max}%.` } : { percent };
}

/** An amount as a form field starts with it: plain digits, and nothing for none. */
export const typed = (usd: number | null | undefined): string => (usd === null || usd === undefined ? '' : String(usd));

export interface SpendLine {
  capUsd: number | null;
  spentUsd: number;
  reservedUsd: number;
}

/** What a monthly cap would do to new jobs, given what the month has cost so far. */
export function capEffect(capUsd: number, { spentUsd, reservedUsd }: SpendLine): string {
  if (capUsd === 0) return 'No new job starts: a cap of $0 stops all spend.';
  if (capUsd <= spentUsd) return `${dollars(spentUsd)} is spent already, so no new job starts until next month.`;
  const left = capUsd - spentUsd - reservedUsd;
  if (left <= 0) return `Jobs that are running may use up the rest, so new ones wait for them to end.`;
  return `That leaves ${dollars(left)} for new jobs this month.`;
}
