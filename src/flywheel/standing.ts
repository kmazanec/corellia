/**
 * What a pattern's record entitles it to: being offered to a goal, and being put
 * in front of the person who can sign it. Pure functions over memos, so every
 * store and every screen applies the same rules.
 *
 * Nothing here grants trust. A record can only bring a pattern to a person, or
 * keep one from being offered.
 */

import type { SplitMemo, SplitPattern, SplitStep } from '../contract/pattern.js';
import { readPatternKey } from './pattern-key.js';

/** Deliveries before a pattern is worth a person's attention: once may be luck. */
const DELIVERIES_TO_SIGN = 2;

/**
 * Whether a split has delivered more trees than it has failed. Only then is it
 * offered, signed or not: a signed split whose failures have caught up is set
 * aside with its signature intact, until its record recovers or a person withdraws it.
 */
export function hasProvenItself(memo: Pick<SplitMemo, 'successes' | 'failures'>): boolean {
  return memo.successes > memo.failures;
}

/** The split to offer a goal of this shape: a signed one first, then the better record. */
export function patternFor(goalShape: string, memos: readonly SplitMemo[]): SplitPattern | null {
  const proven = readPatterns(memos).filter((p) => p.goalShape === goalShape && hasProvenItself(p));
  return proven.sort((a, b) => signedFirst(a, b) || byRecord(a, b) || byKey(a, b))[0] ?? null;
}

/** Why a person cannot sign this memo, or null when they can. */
export function whyNotSignable(memo: SplitMemo): string | null {
  if (readPatternKey(memo.shape) === null) {
    return `"${memo.shape}" is not a key any goal is matched against, so signing it would change nothing`;
  }
  if (!hasProvenItself(memo)) {
    return (
      `"${memo.shape}" has delivered ${memo.successes} tree(s) and failed ${memo.failures}; ` +
      `a split can be signed once it has delivered more often than it has failed`
    );
  }
  return null;
}

/** A pattern that has earned a person's attention, with the record they would be signing. */
export interface PromotionCandidate {
  /** The memo's key: what `corellia trust` takes. */
  shape: string;
  goalShape: string;
  steps: SplitStep[];
  uses: number;
  successes: number;
  failures: number;
  /** The key of the split already signed for this goal shape, which this one has outperformed. */
  replaces?: string;
}

/**
 * The patterns that are ready to sign, most deliveries first: for each goal shape,
 * the unsigned split with the best record, once it has delivered at least twice
 * and no signed split does as well. Pass it `PatternStore.list()`.
 */
export function patternsReadyToSign(memos: readonly SplitMemo[]): PromotionCandidate[] {
  const byGoalShape = new Map<string, SplitPattern[]>();
  for (const pattern of readPatterns(memos)) {
    byGoalShape.set(pattern.goalShape, [...(byGoalShape.get(pattern.goalShape) ?? []), pattern]);
  }

  return [...byGoalShape.values()]
    .flatMap((patterns) => {
      const best = patterns.filter(hasProvenItself).sort((a, b) => byRecord(a, b) || signedFirst(a, b) || byKey(a, b))[0];
      if (best === undefined || best.status === 'trusted' || best.successes < DELIVERIES_TO_SIGN) return [];
      const signed = patterns.filter((p) => p.status === 'trusted').sort((a, b) => byRecord(a, b) || byKey(a, b))[0];
      const { shape, goalShape, steps, uses, successes, failures } = best;
      return [{ shape, goalShape, steps, uses, successes, failures, ...(signed ? { replaces: signed.shape } : {}) }];
    })
    .sort((a, b) => b.successes - a.successes || byKey(a, b));
}

/** The memos whose key can be read. Any other row is kept for the record and never offered. */
function readPatterns(memos: readonly SplitMemo[]): SplitPattern[] {
  return memos.flatMap(({ shape, status, uses, successes, failures }) => {
    const read = readPatternKey(shape);
    return read === null ? [] : [{ shape, status, uses, successes, failures, ...read }];
  });
}

function signedFirst(a: SplitPattern, b: SplitPattern): number {
  return Number(b.status === 'trusted') - Number(a.status === 'trusted');
}

/**
 * The better delivery rate first, then the longer record. The rate counts one
 * extra tree on each side, so a single delivery does not outrank a long good record.
 */
function byRecord(a: SplitPattern, b: SplitPattern): number {
  return rate(b) - rate(a) || b.successes - a.successes;
}

function rate(memo: SplitPattern): number {
  return (memo.successes + 1) / (memo.successes + memo.failures + 2);
}

/** Order by character code, so every machine and every store sorts memos alike. */
export function byKey(a: Pick<SplitMemo, 'shape'>, b: Pick<SplitMemo, 'shape'>): number {
  return a.shape < b.shape ? -1 : a.shape > b.shape ? 1 : 0;
}
