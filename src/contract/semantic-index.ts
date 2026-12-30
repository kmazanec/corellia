/**
 * The ports of meaning-based retrieval (ADR-057): what turns text into vectors,
 * and what stores and compares them.
 *
 * A vector is addressed by the content hash of the text it was made from, never
 * by a path or a commit. That one choice carries the freshness rule: a region
 * that moved keeps its vector, a region that changed has a different key and so
 * no vector until it is embedded again, and nothing stored can go stale.
 */

import type { Metered } from './goal.js';

/** Turns text into vectors. One call is one provider request. */
export interface Embedder {
  /** Names the vector space (endpoint and model). Vectors from two spaces are never compared. */
  readonly space: string;
  /**
   * Embed `texts`, returning one vector per text in the same order. The caller
   * sizes the batch. Rejects when the provider cannot answer.
   */
  embed(texts: readonly string[]): Promise<Metered<Float32Array[]>>;
}

/** One stored region's closeness to a query: cosine similarity, higher is closer. */
export interface ScoredKey {
  key: string;
  score: number;
}

/**
 * Stores vectors for one repo and one vector space, and finds the nearest.
 *
 * The search is always over the `keys` the caller names, because the caller's
 * worktree decides which regions exist; the store only knows which have vectors.
 * An index-backed implementation (pgvector, say) answers `nearest` itself; the
 * one in use scans vectors in process over a {@link VectorLog}.
 */
export interface VectorStore {
  /** The subset of `keys` that have no stored vector of `dimensions` length. */
  missing(keys: readonly string[], dimensions: number): Promise<string[]>;
  /** Store vectors by key, replacing any already stored. */
  put(vectors: ReadonlyMap<string, Float32Array>): Promise<void>;
  /** The `limit` keys nearest `query`, best first. A key with no vector is skipped. */
  nearest(query: Float32Array, keys: readonly string[], limit: number): Promise<ScoredKey[]>;
}

/** Durable storage under an in-process scan: keyed vectors in, keyed vectors out. */
export interface VectorLog {
  /** The stored vectors among `keys`; a key never saved is absent from the result. */
  load(keys: readonly string[]): Promise<Map<string, Float32Array>>;
  /** Save vectors; a later save of a key wins. */
  append(vectors: ReadonlyMap<string, Float32Array>): Promise<void>;
}
