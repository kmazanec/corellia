/**
 * What the factory itself knows about the outside world during a tree: the pages
 * it read, the files it downloaded, the facts on record. Deterministic checks
 * read this instead of believing what an artifact says about its own sources.
 */

import type { AcquiredAsset, ExternalFact } from './external-fact.js';
import type { ExternalNeeds } from './external-needs.js';

/** One page as the factory read it: the body's digest plus the text shown to the model. */
export interface RetrievedPage {
  /** The URL that was asked for. */
  url: string;
  /** The URL that answered, after redirects. */
  finalUrl: string;
  contentType: string;
  /** sha256 (hex) of the body the text was derived from. */
  sha256: string;
  /** Wall-clock ms of retrieval. */
  retrievedAt: number;
  text: string;
  /** Whether the body was cut at the size limit. */
  truncated: boolean;
}

/**
 * How far a recorded fact can be relied on:
 * - `current`     — recorded, or re-checked against its source, within the freshness window.
 * - `stale`       — older than the window and not yet re-checked.
 * - `unreachable` — past the window, and its source could not be read when re-checked.
 * - `changed`     — its source no longer contains the cited passage. Not usable.
 */
export type FactStanding = 'current' | 'stale' | 'unreachable' | 'changed';

export interface KnownFact {
  fact: ExternalFact;
  standing: FactStanding;
  /** Wall-clock ms at which the source was last seen to support the fact. */
  confirmedAt: number;
}

/** The evidence a tree's deterministic checks may consult. */
export interface ExternalEvidence {
  /** What the commission declared, in force for the whole tree. */
  needs: ExternalNeeds;
  /** A page `web_fetch` returned to this goal, by the URL asked for or the one that answered. */
  pageRead(goalId: string, url: string): RetrievedPage | null;
  /** The latest recorded download to a repo-relative path. */
  assetAt(path: string): Promise<AcquiredAsset | null>;
  /** The latest recorded fact with this id. */
  factById(id: string): Promise<KnownFact | null>;
}
