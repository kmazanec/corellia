import { describe, expect, it } from 'vitest';
import { scopesOverlap } from '../../src/listener/scope-overlap.js';

describe('scopesOverlap', () => {
  it.each([
    [['src/a'], ['src/a']],
    [['src'], ['src/a/b.ts']],
    [['src/'], ['src/a/']],
    [['src/a/'], ['src/a']],
    [[], ['src/a']],
    [['.'], ['src/a']],
    [['./src'], ['src/a']],
  ])('%j and %j overlap, either way round', (a, b) => {
    expect(scopesOverlap(a, b)).toBe(true);
    expect(scopesOverlap(b, a)).toBe(true);
  });

  it.each([
    [['src/a/'], ['src/b/']],
    [['src/a'], ['src/ab']],
  ])('%j and %j do not', (a, b) => {
    expect(scopesOverlap(a, b)).toBe(false);
  });
});
