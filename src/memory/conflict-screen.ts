/**
 * The cheap first look for contradiction: do two claims share a subject and
 * differ in what they say about it? It reads words, not meaning, so it only ever
 * raises a suspicion. A judge settles the pairs it raises, and pairs it does not
 * raise cost nothing.
 */

import { claimTerms, sharedCount, stem, wordsOf } from './terms.js';

/**
 * What made a pair look opposed, strongest first:
 *
 * - `polarity` — one claim negates something and the other negates nothing.
 * - `opposed`  — each uses the opposite word of a known pair (before/after).
 * - `shifted`  — both negate, but not the same thing (X not Y / Y not X).
 * - `value`    — the same subject with different numbers.
 * - `swapped`  — the same sentence with one word exchanged (npm/pnpm).
 */
export type ConflictSignal = 'polarity' | 'opposed' | 'shifted' | 'value' | 'swapped';

export interface Suspicion {
  signal: ConflictSignal;
  /** Share of the shorter claim's terms that both claims use, 0 to 1. */
  overlap: number;
}

const STRENGTH: Record<ConflictSignal, number> = { polarity: 4, opposed: 3, shifted: 2, value: 1, swapped: 0 };

const NEGATORS = new Set(
  'not never no without avoid avoids avoiding cannot neither nor none forbid forbidden prohibit prohibited disallow disallowed refrain'.split(
    ' ',
  ),
);

const OPPOSITES: readonly (readonly [string, string])[] = [
  ['before', 'after'],
  ['first', 'last'],
  ['enable', 'disable'],
  ['allow', 'deny'],
  ['required', 'optional'],
  ['sync', 'async'],
  ['synchronous', 'asynchronous'],
  ['parallel', 'serial'],
  ['parallel', 'sequential'],
  ['concurrently', 'serially'],
  ['true', 'false'],
  ['on', 'off'],
  ['include', 'exclude'],
  ['mutable', 'immutable'],
  ['safe', 'unsafe'],
  ['valid', 'invalid'],
  ['increase', 'decrease'],
  ['more', 'fewer'],
  ['more', 'less'],
  ['minimum', 'maximum'],
  ['start', 'stop'],
  ['open', 'closed'],
  ['keep', 'drop'],
  ['keep', 'delete'],
  ['add', 'remove'],
  ['accept', 'reject'],
  ['pass', 'fail'],
  ['present', 'absent'],
  ['local', 'remote'],
  ['public', 'private'],
  ['ascending', 'descending'],
  ['early', 'late'],
  ['same', 'different'],
  ['shared', 'separate'],
  ['shared', 'isolated'],
  ['supported', 'unsupported'],
];

const NEGATOR_STEMS = new Set([...NEGATORS].map(stem));
const OPPOSITE_STEMS = OPPOSITES.map(([x, y]) => [stem(x), stem(y)] as const);

const MIN_SHARED_TERMS = 2;
const MIN_OVERLAP = 0.5;
/** A swapped word is the weakest sign, so the sentences around it must match more closely. */
const MIN_SWAPPED_OVERLAP = 0.6;
const MAX_SWAPPED_TERMS = 2;

/** Whether two claims might contradict each other, and what suggests it. */
export function suspectContradiction(a: string, b: string): Suspicion | null {
  const left = readClaim(a);
  const right = readClaim(b);
  const shared = sharedCount(left.terms, right.terms);
  const smaller = Math.min(left.terms.size, right.terms.size);
  if (smaller === 0) return null;
  const overlap = shared / smaller;
  if (overlap < MIN_OVERLAP || (shared < MIN_SHARED_TERMS && shared < smaller)) return null;

  const signal = signalBetween(left, right, shared, overlap);
  return signal === null ? null : { signal, overlap };
}

/** Order suspicions so the likeliest contradictions are judged first. */
export function compareSuspicions(a: Suspicion, b: Suspicion): number {
  return STRENGTH[b.signal] - STRENGTH[a.signal] || b.overlap - a.overlap;
}

/** Whether the claims say opposite things on their face, not merely different things. */
export function opposesOnItsFace(suspicion: Suspicion | null): boolean {
  return suspicion !== null && (suspicion.signal === 'polarity' || suspicion.signal === 'opposed');
}

interface ReadClaim {
  /** Every word, for finding opposites that are otherwise function words. */
  words: Set<string>;
  /** What the claim is about: no negators, no numbers. */
  terms: Set<string>;
  numbers: Set<string>;
  /** The term each negator applies to: the next one that carries meaning. */
  negated: Set<string>;
}

function readClaim(text: string): ReadClaim {
  const words = wordsOf(text);
  const isNumber = (term: string): boolean => /^\d/.test(term);
  const all = claimTerms(text);
  return {
    words: new Set(words.map(stem)),
    terms: new Set([...all].filter((term) => !NEGATOR_STEMS.has(term) && !isNumber(term))),
    numbers: new Set(words.filter(isNumber)),
    negated: negatedTerms(words),
  };
}

function negatedTerms(words: readonly string[]): Set<string> {
  const negated = new Set<string>();
  for (const [index, word] of words.entries()) {
    if (!NEGATORS.has(word)) continue;
    const [target] = claimTerms(words.slice(index + 1).filter((later) => !NEGATORS.has(later)).join(' '));
    negated.add(target ?? word);
  }
  return negated;
}

function signalBetween(a: ReadClaim, b: ReadClaim, shared: number, overlap: number): ConflictSignal | null {
  if ((a.negated.size === 0) !== (b.negated.size === 0)) return 'polarity';
  if (OPPOSITE_STEMS.some(([x, y]) => splitsAcross(a, b, x, y) || splitsAcross(b, a, x, y))) {
    return 'opposed';
  }
  if (!sameSet(a.negated, b.negated)) return 'shifted';
  if (a.numbers.size > 0 && b.numbers.size > 0 && !sameSet(a.numbers, b.numbers)) return 'value';
  const onlyInA = a.terms.size - shared;
  const onlyInB = b.terms.size - shared;
  const swapped = [onlyInA, onlyInB].every((count) => count >= 1 && count <= MAX_SWAPPED_TERMS);
  return swapped && overlap >= MIN_SWAPPED_OVERLAP ? 'swapped' : null;
}

function splitsAcross(a: ReadClaim, b: ReadClaim, x: string, y: string): boolean {
  return a.words.has(x) && !b.words.has(x) && b.words.has(y) && !a.words.has(y);
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((value) => b.has(value));
}
