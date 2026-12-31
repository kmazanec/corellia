import { describe, expect, it } from 'vitest';
import { isInScope } from '../../src/library/checks.js';
import { scopeWithin } from '../../src/library/scope.js';

describe('isInScope', () => {
  it.each([
    ['src/a.ts', ['.']],
    ['src/a.ts', ['./']],
    ['src/a.ts', ['./src/']],
    ['src/a.ts', ['src']],
    ['src/a.ts', []],
    ['package.json', ['package.json']],
  ])('%s is in %j', (path, scope) => {
    expect(isInScope(path, scope)).toBe(true);
  });

  it.each([
    ['srcs/a.ts', ['src']],
    ['src/../lib/a.ts', ['src/']],
    ['../other/a.ts', ['.']],
    ['..', ['.']],
    ['/etc/passwd', ['.']],
  ])('%s is not in %j', (path, scope) => {
    expect(isInScope(path, scope)).toBe(false);
  });
});

describe('scopeWithin', () => {
  it('compares whole scopes, reading an empty one as the repo', () => {
    expect(scopeWithin(['src/'], ['src/a/', 'src/b.ts'])).toBe(true);
    expect(scopeWithin(['src/'], ['src/a/', 'docs/'])).toBe(false);
    expect(scopeWithin(['src/'], [])).toBe(false);
    expect(scopeWithin([], ['src/'])).toBe(true);
    expect(scopeWithin(['.'], [])).toBe(true);
  });
});
