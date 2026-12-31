import { describe, expect, it } from 'vitest';
import type { SplitMemo } from '../../src/contract/pattern.js';
import { patternFor, patternsReadyToSign, whyNotSignable } from '../../src/flywheel/standing.js';

const FEATURE = 'deliver-intent:production:area-code:list+text';
const DOCS = 'deliver-intent:production:docs:list+text';

function memo(shape: string, successes: number, failures: number, status: SplitMemo['status'] = 'provisional'): SplitMemo {
  return { shape, status, uses: successes + failures, successes, failures };
}

const plain = (successes: number, failures: number, status?: SplitMemo['status']) =>
  memo(`${FEATURE} => implement`, successes, failures, status);
const careful = (successes: number, failures: number, status?: SplitMemo['status']) =>
  memo(`${FEATURE} => characterize, implement(1)`, successes, failures, status);

describe('patternFor: the split a goal is offered', () => {
  it('is never one whose trees failed as often as they delivered', () => {
    expect(patternFor(FEATURE, [plain(0, 1)])).toBeNull();
    expect(patternFor(FEATURE, [plain(3, 3, 'trusted')])).toBeNull();
  });

  it('is the one with the better record, so a better split takes over', () => {
    expect(patternFor(FEATURE, [plain(3, 2), careful(4, 0)])?.shape).toBe(careful(4, 0).shape);
    // One lucky delivery does not outrank a long good record.
    expect(patternFor(FEATURE, [plain(9, 1), careful(1, 0)])?.shape).toBe(plain(9, 1).shape);
  });

  it('is the signed one while that one still works, and the next best when it stops', () => {
    expect(patternFor(FEATURE, [plain(3, 1, 'trusted'), careful(9, 0)])?.shape).toBe(plain(3, 1).shape);
    expect(patternFor(FEATURE, [plain(3, 4, 'trusted'), careful(9, 0)])?.shape).toBe(careful(9, 0).shape);
  });

  it('is only ever one of the same goal shape, read from a current key', () => {
    expect(patternFor(DOCS, [plain(5, 0)])).toBeNull();
    expect(patternFor(FEATURE, [memo('deliver-intent|constraints|auth user', 5, 0, 'trusted')])).toBeNull();
  });
});

describe('patternsReadyToSign: what a person is shown', () => {
  it('lists the best unsigned split of each shape once it has delivered twice, with its record', () => {
    const docs = memo(`${DOCS} => write-docs`, 2, 0);
    expect(patternsReadyToSign([plain(2, 1), careful(5, 0), docs, memo('spike|{}|try thing', 9, 0)])).toEqual([
      {
        shape: careful(5, 0).shape,
        goalShape: FEATURE,
        steps: [
          { type: 'characterize', many: false, after: [] },
          { type: 'implement', many: false, after: [0] },
        ],
        uses: 5,
        successes: 5,
        failures: 0,
      },
      expect.objectContaining({ shape: docs.shape }),
    ]);
  });

  it('leaves out a single delivery, a failing split, and a shape whose signed split does as well', () => {
    expect(patternsReadyToSign([plain(1, 0)])).toEqual([]);
    expect(patternsReadyToSign([plain(2, 2)])).toEqual([]);
    expect(patternsReadyToSign([plain(5, 0, 'trusted'), careful(5, 0)])).toEqual([]);
  });

  it('names the signed split that a better one has outperformed', () => {
    expect(patternsReadyToSign([plain(3, 2, 'trusted'), careful(4, 0)])).toEqual([
      expect.objectContaining({ shape: careful(4, 0).shape, replaces: plain(3, 2).shape }),
    ]);
  });
});

describe('whyNotSignable', () => {
  it('refuses a failing split and a key nothing is matched against', () => {
    expect(whyNotSignable(plain(1, 0))).toBeNull();
    expect(whyNotSignable(plain(1, 1))).toContain('delivered 1 tree(s) and failed 1');
    expect(whyNotSignable(memo('spike|{}|try thing', 9, 0))).toContain('not a key any goal is matched against');
  });
});
