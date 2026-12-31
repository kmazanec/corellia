/**
 * Meaning-based search over one repo (ADR-057): read the caller's worktree,
 * embed the regions that have no vector yet, rank them all against the query,
 * and return pointers to the nearest.
 *
 * Freshness needs no invalidation. Regions come from disk at the moment of the
 * search and vectors are looked up by the hash of that text, so an edited region
 * is either embedded as it now reads or absent from the answer. Because other
 * leaves may write while a search embeds, each hit is read once more before it
 * is returned.
 *
 * One index serves every tree working on the repo: their worktrees differ, but
 * the text they share has the same key and is embedded once.
 */

import type { Usage } from '../../contract/goal.js';
import type { Embedder, VectorStore } from '../../contract/semantic-index.js';
import type { Chunk } from './chunks.js';
import { readCorpus, readFileChunks, type CorpusView } from './corpus.js';

/** What one search may spend building the index before it answers with what it has. */
export interface IndexingLimits {
  /** Text embedded per search. Bounds the cost of the first search over a large repo. */
  charsPerSearch: number;
  /** Time spent embedding per search. */
  msPerSearch: number;
  /** One provider request: how many regions, and how much text. */
  textsPerRequest: number;
  charsPerRequest: number;
  requestsAtOnce: number;
}

export const DEFAULT_INDEXING_LIMITS: IndexingLimits = {
  charsPerSearch: 6_000_000,
  msPerSearch: 90_000,
  textsPerRequest: 64,
  charsPerRequest: 100_000,
  requestsAtOnce: 4,
};

/** Spare hits ranked beyond the limit, to replace any that changed during the search. */
const SPARE_HITS = 10;

export interface SearchRequest {
  query: string;
  /** Repo-relative directory or file to search under; absent searches everything. */
  path?: string;
  limit: number;
}

export interface RegionPointer {
  path: string;
  startLine: number;
  endLine: number;
  label: string;
  /** Cosine similarity to the query; higher is closer. */
  score: number;
}

export interface SearchOutcome {
  pointers: RegionPointer[];
  /** How many regions the worktree has under the searched path. */
  regions: number;
  /** How many of them were not ranked because they have no vector yet. */
  unindexed: number;
  /** Why embedding stopped early, when a failure stopped it. */
  indexingFailure?: string;
  /** Files and regions never indexed because they may hold a credential. */
  withheld: number;
}

/** Called with the usage of every embedding request a search makes, as each completes. */
export type SpendMeter = (usage: Usage) => void;

export class SemanticIndex {
  readonly #embedder: Embedder;
  readonly #vectors: VectorStore;
  readonly #limits: IndexingLimits;
  /** Settles when no search is embedding. Leaves searching side by side would otherwise each pay for the same regions. */
  #indexing: Promise<unknown> = Promise.resolve();

  constructor(embedder: Embedder, vectors: VectorStore, limits: IndexingLimits = DEFAULT_INDEXING_LIMITS) {
    this.#embedder = embedder;
    this.#vectors = vectors;
    this.#limits = limits;
  }

  /** Rejects when the query cannot be embedded, or the worktree or the store cannot be read. */
  async search(view: CorpusView, request: SearchRequest, onSpend: SpendMeter): Promise<SearchOutcome> {
    const { chunks, withheld } = await readCorpus(view, request.path);
    if (chunks.length === 0) return { pointers: [], regions: 0, unindexed: 0, withheld };

    const embedded = await this.#embedder.embed([request.query]);
    onSpend(embedded.usage);
    const query = embedded.value[0]!;

    const coverage = await this.#whenIdle(() => this.#embedMissing(chunks, query.length, onSpend));
    return {
      pointers: await this.#nearest(view, query, chunks, request.limit),
      regions: chunks.length,
      withheld,
      ...coverage,
    };
  }

  /** Embed the regions with no vector, up to the limits, keeping each request's vectors as it completes. */
  async #embedMissing(
    chunks: readonly Chunk[],
    dimensions: number,
    onSpend: SpendMeter,
  ): Promise<Pick<SearchOutcome, 'unindexed' | 'indexingFailure'>> {
    const byKey = new Map(chunks.map((chunk) => [chunk.key, chunk]));
    const missing = await this.#vectors.missing([...byKey.keys()], dimensions);
    const requests = requestsFor(missing.map((key) => byKey.get(key)!), this.#limits);
    const deadline = Date.now() + this.#limits.msPerSearch;
    const stillMissing = new Set(missing);
    let failure: string | undefined;

    const sendInTurn = async (): Promise<void> => {
      while (failure === undefined && Date.now() < deadline) {
        const request = requests.shift();
        if (request === undefined) return;
        try {
          const { value, usage } = await this.#embedder.embed(request.map((chunk) => chunk.text));
          onSpend(usage);
          await this.#vectors.put(new Map(request.map((chunk, i) => [chunk.key, value[i]!])));
          for (const { key } of request) stillMissing.delete(key);
        } catch (err) {
          failure ??= err instanceof Error ? err.message : String(err);
        }
      }
    };
    await Promise.all(Array.from({ length: this.#limits.requestsAtOnce }, sendInTurn));

    return {
      unindexed: chunks.filter((chunk) => stillMissing.has(chunk.key)).length,
      ...(failure !== undefined ? { indexingFailure: failure } : {}),
    };
  }

  async #nearest(
    view: CorpusView,
    query: Float32Array,
    chunks: readonly Chunk[],
    limit: number,
  ): Promise<RegionPointer[]> {
    const byKey = new Map<string, Chunk[]>();
    for (const chunk of chunks) {
      const twins = byKey.get(chunk.key);
      if (twins === undefined) byKey.set(chunk.key, [chunk]);
      else twins.push(chunk);
    }

    const pointers: RegionPointer[] = [];
    for (const { key, score } of await this.#vectors.nearest(query, [...byKey.keys()], limit + SPARE_HITS)) {
      for (const chunk of byKey.get(key)!) {
        if (pointers.length === limit) return pointers;
        const current = await rereadChunk(view.root, chunk);
        if (current === undefined) continue;
        const { path, startLine, endLine, label } = current;
        pointers.push({ path, startLine, endLine, label, score });
      }
    }
    return pointers;
  }

  /** Run `task` after every indexing task started before it. */
  #whenIdle<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#indexing.then(task);
    this.#indexing = result.catch(() => undefined);
    return result;
  }
}

/** The region with the same text nearest where `chunk` was, or undefined when its file no longer holds that text. */
async function rereadChunk(root: string, chunk: Chunk): Promise<Chunk | undefined> {
  const { chunks } = await readFileChunks(root, chunk.path);
  const distance = (candidate: Chunk): number => Math.abs(candidate.startLine - chunk.startLine);
  return chunks
    .filter((candidate) => candidate.key === chunk.key)
    .sort((a, b) => distance(a) - distance(b))[0];
}

/** Group regions into provider requests, stopping at what one search may embed. */
function requestsFor(chunks: readonly Chunk[], limits: IndexingLimits): Chunk[][] {
  const requests: Chunk[][] = [];
  let requestChars = 0;
  let searchChars = 0;
  for (const chunk of chunks) {
    searchChars += chunk.text.length;
    if (searchChars > limits.charsPerSearch) break;
    const current = requests.at(-1);
    if (
      current === undefined ||
      current.length === limits.textsPerRequest ||
      requestChars + chunk.text.length > limits.charsPerRequest
    ) {
      requests.push([chunk]);
      requestChars = chunk.text.length;
    } else {
      current.push(chunk);
      requestChars += chunk.text.length;
    }
  }
  return requests;
}
