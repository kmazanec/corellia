/**
 * Money, wherever it is stored or added up for a spend cap or a bill (ADR-063):
 * whole millionths of a dollar. Dollars as decimals appear only at the edges,
 * where a provider reports a cost and where a person reads or sets an amount.
 */

const MICROS_PER_USD = 1_000_000;
const WHOLE_BPS = 10_000;

export const toMicros = (usd: number): number => Math.round(usd * MICROS_PER_USD);

export const toUsd = (micros: number): number => micros / MICROS_PER_USD;

/** `micros` with a markup of `bps` hundredths of a percent on top, never rounded up. */
export const withMarkup = (micros: number, bps: number): number => micros + Math.floor((micros * bps) / WHOLE_BPS);

/** The most that can be spent at cost so that, marked up by `bps`, it stays within `micros`. */
export const beforeMarkup = (micros: number, bps: number): number => Math.floor((micros * WHOLE_BPS) / (WHOLE_BPS + bps));
