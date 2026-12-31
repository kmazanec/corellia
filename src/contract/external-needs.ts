/**
 * What a goal declares it needs from outside the repo: files to vendor and
 * values to look up. Declaring a need is what makes it checkable — a declared
 * file must exist with the digest recorded when it was fetched, and a declared
 * fact must be recorded with a source before the value may be used.
 *
 * A commission declares its needs once, on {@link ExternalNeeds}. A goal below
 * the root declares its own on its spec, under the keys in {@link SPEC_ASSETS}
 * and {@link SPEC_FACTS}.
 */

/** "I need this file from this URL at this path." */
export interface DeclaredAsset {
  /** Absolute https URL to fetch. */
  url: string;
  /** Repo-relative path to write it to. */
  path: string;
  /** Digest (hex sha256) the file must have, when the author knows it. */
  sha256?: string;
}

/** "This value must be looked up, not recalled." */
export interface DeclaredFact {
  /** Stable kebab-case key; the id of the recorded fact that answers it. */
  id: string;
  /** What to find out, precisely enough to have one right answer. */
  question: string;
  /** Pages to read first, when the author knows the authoritative ones. */
  sources?: string[];
}

/** A commission's needs from outside, in force for its whole tree. */
export interface ExternalNeeds {
  /**
   * Hosts `fetch_resource` may download from (`example.com`, or
   * `example.com:8443` for another port), exact names only. A host that a listed
   * one redirects to must be listed as well. The host of each entry in `assets`
   * is allowed without repeating it here.
   */
  hosts?: string[];
  assets?: DeclaredAsset[];
  facts?: DeclaredFact[];
}

/** The spec key under which a goal below the root lists the files it must vendor. */
export const SPEC_ASSETS = 'externalAssets';
/** The spec key under which a goal below the root lists the values it must cite. */
export const SPEC_FACTS = 'externalFacts';
