import type { Metered } from '../../src/contract/goal.js';
import type { Embedder } from '../../src/contract/semantic-index.js';

/** Words that mean the same thing share a dimension; any other word lands in a hashed one. */
const CONCEPTS: string[][] = [
  ['abandoned', 'leftover', 'orphaned', 'stale', 'expired'],
  ['cart', 'carts', 'basket', 'baskets', 'checkout'],
  ['cleanup', 'purge', 'reap', 'remove', 'discard'],
  ['customer', 'shopper', 'buyer'],
  ['greet', 'hello', 'welcome', 'salutation'],
  ['invoice', 'bill', 'billing', 'receipt'],
];
const HASHED_DIMENSIONS = 16;

/**
 * A deterministic stand-in for an embedding model: a bag of words in which
 * synonyms are the same word. It records every text it is asked to embed.
 */
export class ConceptEmbedder implements Embedder {
  readonly space = 'concepts';
  readonly embedded: string[] = [];
  /** When set, every request after the query's own fails with this message. */
  failure: string | undefined;

  async embed(texts: readonly string[]): Promise<Metered<Float32Array[]>> {
    if (this.failure !== undefined && texts.length > 0 && this.embedded.length > 0) throw new Error(this.failure);
    this.embedded.push(...texts);
    return {
      value: texts.map(vectorOf),
      usage: { promptTokens: texts.length * 10, completionTokens: 0, costUsd: texts.length * 0.001 },
    };
  }

  /** The texts embedded since the last call. */
  takeEmbedded(): string[] {
    return this.embedded.splice(0);
  }
}

function vectorOf(text: string): Float32Array {
  const vector = new Float32Array(CONCEPTS.length + HASHED_DIMENSIONS);
  const words = text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z]+/g) ?? [];
  for (const word of words) {
    const concept = CONCEPTS.findIndex((synonyms) => synonyms.includes(word));
    if (concept !== -1) vector[concept]! += 3;
    else vector[CONCEPTS.length + (hash(word) % HASHED_DIMENSIONS)]! += 0.2;
  }
  return vector;
}

function hash(word: string): number {
  let value = 7;
  for (const char of word) value = (value * 31 + char.charCodeAt(0)) >>> 0;
  return value;
}
