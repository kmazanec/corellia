/**
 * Facts and files that come from outside the repo, with their provenance.
 *
 * A repo fact is checked by re-reading the repo at a SHA. An external fact — a
 * tax rate, an API limit, a vendored PDF — has no SHA to check against, so it
 * carries the next best thing: the source it was read from and a digest of what
 * that source said at the time. Verify-on-read then means fetching the source
 * again and comparing.
 */

/** Where an external fact was read, and proof of what was there. */
export interface FactSource {
  url: string;
  /** sha256 (hex) of the retrieved body. */
  sha256: string;
  /** Wall-clock ms of retrieval. */
  retrievedAt: number;
  /** The short passage that states the fact, quoted. */
  excerpt: string;
}

/** One load-bearing value the factory looked up instead of recalling. */
export interface ExternalFact {
  /** Stable kebab-case key, e.g. `irs-standard-deduction-2025-single`. */
  id: string;
  /** The claim in one sentence. */
  claim: string;
  /** The value as it should appear in the product. */
  value: string;
  source: FactSource;
  confidence: 'low' | 'medium' | 'high';
}

/** A binary or data file fetched from outside and vendored into the worktree. */
export interface AcquiredAsset {
  url: string;
  /** Repo-relative path it was written to. */
  path: string;
  sha256: string;
  bytes: number;
  contentType: string;
}
