import { describe, expect, it } from 'vitest';
import { pgJson, pgText } from '../../src/substrate/pg-text.js';

describe('text for Postgres', () => {
  it('replaces NUL characters and halves of surrogate pairs, in keys as in values', () => {
    const stored = JSON.parse(pgJson({ 'a\0b': ['PNG\0\0', '👍'.slice(0, 1), '👍'.slice(1)] })) as unknown;
    expect(stored).toEqual({ 'a\ufffdb': ['PNG\ufffd\ufffd', '\ufffd', '\ufffd'] });
    expect(pgText('a\0b')).toBe('a\ufffdb');
  });

  it('leaves every other text as it is', () => {
    const value = { text: '👍 "quoted" \\u0000 \\\\ud83d \t\n\u0001 é', nested: [null, 1, { deep: '\\' }] };
    expect(JSON.parse(pgJson(value))).toEqual(value);
    expect(pgText('\\u0000 👍')).toBe('\\u0000 👍');
  });
});
