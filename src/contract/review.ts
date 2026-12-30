/**
 * What a tree changed, for whoever reviews it: the manifest, which sums the change
 * up so that intent can be judged without reading raw lines, and the lines
 * themselves.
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

/** Why the log holds no lines for a changed file. */
export type DiffOmission =
  /** It is not text. */
  | 'binary'
  /** Going by its name, it may hold nothing but credentials. */
  | 'credential-file'
  | 'file-too-large'
  /** The files before it used up the room one tree's diff has. */
  | 'record-full'
  /** Git could not give its content, as for a submodule. */
  | 'unreadable';

/** One changed file and the lines that changed in it: either `patch` or `omitted` is set. */
export interface FileDiff extends ReviewFile {
  /** Where the file was before a rename. */
  from?: string;
  /**
   * The hunks of a unified diff, without its file headers; empty when no line
   * changed. A line that may hold a credential says so in place of its text.
   */
  patch?: string;
  /** `patch` stops before the end of the change. */
  cut?: true;
  omitted?: DiffOmission;
}

/** What a tree changed, line by line, within fixed limits. */
export interface ChangeDiff {
  files: FileDiff[];
  /** How many files changed, when more did than are listed. */
  total: number;
}
