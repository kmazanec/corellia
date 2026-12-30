/**
 * A {@link VectorStore} that compares vectors in process: it keeps the ones in
 * use in memory as unit vectors and ranks by dot product over all of them.
 *
 * Every query costs one pass over the corpus and every vector costs its
 * dimensions times four bytes of memory. ADR-057 records the measured size at
 * which that stops being fine; past it, an index-backed store replaces this one
 * behind the same port.
 */

import type { ScoredKey, VectorLog, VectorStore } from '../../contract/semantic-index.js';

/** How many vectors nobody asked for lately stay in memory before they are released. */
const IDLE_VECTORS_KEPT = 10_000;

export class ScanningVectorStore implements VectorStore {
  readonly #log: VectorLog;
  readonly #units = new Map<string, Float32Array>();

  constructor(log: VectorLog) {
    this.#log = log;
  }

  async missing(keys: readonly string[], dimensions: number): Promise<string[]> {
    await this.#load(keys);
    return keys.filter((key) => this.#units.get(key)?.length !== dimensions);
  }

  async put(vectors: ReadonlyMap<string, Float32Array>): Promise<void> {
    for (const [key, vector] of vectors) this.#units.set(key, toUnit(vector));
    await this.#log.append(vectors);
  }

  async nearest(query: Float32Array, keys: readonly string[], limit: number): Promise<ScoredKey[]> {
    await this.#load(keys);
    const unit = toUnit(query);
    const best: ScoredKey[] = [];
    for (const key of keys) {
      const vector = this.#units.get(key);
      if (vector === undefined || vector.length !== unit.length) continue;
      insertByScore(best, { key, score: dot(unit, vector) }, limit);
    }
    return best;
  }

  /** Bring `keys` into memory, releasing vectors other searches left behind. */
  async #load(keys: readonly string[]): Promise<void> {
    const absent = keys.filter((key) => !this.#units.has(key));
    if (absent.length > 0) {
      for (const [key, vector] of await this.#log.load(absent)) this.#units.set(key, toUnit(vector));
    }
    if (this.#units.size > keys.length + IDLE_VECTORS_KEPT) {
      const wanted = new Set(keys);
      for (const key of this.#units.keys()) if (!wanted.has(key)) this.#units.delete(key);
    }
  }
}

function insertByScore(best: ScoredKey[], candidate: ScoredKey, limit: number): void {
  if (best.length === limit && candidate.score <= best[limit - 1]!.score) return;
  let at = best.length;
  while (at > 0 && best[at - 1]!.score < candidate.score) at--;
  best.splice(at, 0, candidate);
  if (best.length > limit) best.pop();
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

function toUnit(vector: Float32Array): Float32Array {
  const length = Math.sqrt(dot(vector, vector));
  return length === 0 ? vector : vector.map((value) => value / length);
}
