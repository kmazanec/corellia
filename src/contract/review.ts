/**
 * The review manifest: what a collected tree changed, summarized so a reviewer
 * (or a gate) can judge intent without reading raw diff lines.
 *
 * Every field is computed from git and the source text, never by a model.
 */

export interface ReviewFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  inScope: boolean;
}

/** How a file's exported names changed. `changed` holds names whose signature line differs. */
export interface SymbolDelta {
  path: string;
  added: string[];
  removed: string[];
  changed: string[];
}

export interface TestDelta {
  /** Test files the tree touched. */
  files: string[];
  /** Test cases added and removed across them. */
  casesAdded: number;
  casesRemoved: number;
  /** The removed cases by file and name. A case that is now skipped counts as removed. */
  removedCases?: { path: string; name: string }[];
}

export interface ReviewManifest {
  scope: string[];
  /** Whether every changed file lies inside the declared scope. */
  scopeConforms: boolean;
  files: ReviewFile[];
  symbols: SymbolDelta[];
  /** Changed files that other modules treat as contracts (shared types, schemas, manifests). */
  contracts: string[];
  tests: TestDelta;
}
