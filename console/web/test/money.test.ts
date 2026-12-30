import { describe, expect, it } from 'vitest';

import { capEffect, dollars, parseDollars, parsePercent, typed } from '../src/lib/money';

describe('parseDollars', () => {
  const cap = (text: string) => parseDollars(text, { max: 1_000_000, zero: true });

  it.each([
    ['250', 250],
    [' $1,250.50 ', 1250.5],
    ['1000000', 1_000_000],
    ['.5', 0.5],
    ['0', 0],
  ])('reads %j', (text, usd) => {
    expect(cap(text)).toEqual({ usd });
  });

  it.each(['', '  ', '$', '.', '-5', '1,5', '1.2.3', '12abc', '1e3', 'Infinity', '0x10', '1 000'])('refuses %j rather than guess', (text) => {
    expect(cap(text)).toEqual({ error: expect.stringContaining('amount in dollars') as string });
  });

  it('holds the amount to its bounds', () => {
    expect(cap('1000000.01')).toEqual({ error: 'At most $1,000,000.00.' });
    expect(parseDollars('0', { max: 1000, zero: false })).toEqual({ error: 'More than $0.' });
  });

  it('reads back what a field starts with', () => {
    for (const usd of [0, 0.5, 12.34, 1250]) expect(cap(typed(usd))).toEqual({ usd });
    expect(typed(null)).toBe('');
  });
});

describe('parsePercent', () => {
  it('takes hundredths of a percent and no less', () => {
    expect(parsePercent('12.5 %', { max: 1000 })).toEqual({ percent: 12.5 });
    expect(parsePercent('0', { max: 1000 })).toEqual({ percent: 0 });
    expect(parsePercent('1000.01', { max: 1000 })).toEqual({ error: 'At most 1000%.' });
    for (const text of ['', '12.345', '-1', 'twenty']) expect(parsePercent(text, { max: 1000 })).toHaveProperty('error');
  });
});

describe('capEffect', () => {
  const month = { capUsd: null, spentUsd: 12.3, reservedUsd: 5 };

  it('says what a cap does to the jobs that come next', () => {
    expect(capEffect(0, month)).toMatch(/No new job starts/);
    expect(capEffect(10, month)).toBe('$12.30 is spent already, so no new job starts until next month.');
    expect(capEffect(12.3, month)).toMatch(/until next month/);
    expect(capEffect(15, month)).toMatch(/wait for them to end/);
    expect(capEffect(20, month)).toBe('That leaves $2.70 for new jobs this month.');
  });
});

it('shows a sum of less than a cent as more than nothing', () => {
  expect([dollars(0), dollars(0.0042), dollars(1234.5)]).toEqual(['$0.00', '$0.0042', '$1,234.50']);
});
