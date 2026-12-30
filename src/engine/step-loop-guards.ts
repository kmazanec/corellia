import { posix } from 'node:path';
import type { GoalTypeDef } from '../contract/goal-type.js';

/**
 * The set of tool names whose effects are read-only (fs.read / retrieval grants
 * only). A byte-identical re-invocation of any of these within the same attempt
 * is refused: it cannot produce new information. Write-mutating tools (fs.write,
 * test.run_*, repo.*) are never guarded.
 */
export const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'read_file',
  'list_dir',
  'search',
  'find_symbol',
  'find_exemplar',
  'conventions_for',
  'stack_versions',
  'impact',
]);

/**
 * Read tools whose answer follows the worktree as it changes. A repeated call is
 * a new question, not a duplicate: any edit, by this leaf or a sibling, can move
 * what it finds. Such a call still counts as reading.
 */
const LIVE_READ_TOOL_NAMES: ReadonlySet<string> = new Set(['semantic_search']);

/** Whether a call gathers context rather than producing anything. */
export function isReadCall(toolName: string): boolean {
  return READ_ONLY_TOOL_NAMES.has(toolName) || LIVE_READ_TOOL_NAMES.has(toolName);
}

/** Grants that let a leaf mutate the product/repo. */
const PRODUCT_WRITE_GRANTS: ReadonlySet<string> = new Set(['fs.write', 'docs.issues.write']);

/**
 * An explore-then-emit leaf (ADR-039): outputSchema plus no product-write grant.
 * This shape legitimately reads to gather context, then emits one structured
 * artifact, and never has cause to read-write-reread.
 */
export function isExploreThenEmitLeaf(typeDef: GoalTypeDef): boolean {
  return (
    typeDef.outputSchema !== undefined &&
    !typeDef.grants.some((g) => PRODUCT_WRITE_GRANTS.has(g))
  );
}

/**
 * Build the deduplication key for one tool call.
 * Format: `<name>\0<stable-json-args>`; the NUL separator cannot appear in JSON.
 */
export function dupKey(name: string, args: Record<string, unknown>): string {
  return `${name}\0${stableJsonStringify(args)}`;
}

/**
 * Cache of prior read-only tool outputs, keyed by dupKey. A refused duplicate
 * read hands the cached output back inline (prefixed) so the leaf proceeds
 * instead of reasoning around a bare refusal. The cache is released in lockstep
 * with the dedup guard: an evicted or write-invalidated entry drops both, so a
 * re-read is allowed and no stale content is served.
 */
export type ReadOutputCache = Map<string, string>;

/**
 * Release the duplicate-read guard for one call, so the model may ask again: its
 * result was evicted from the transcript, or it failed and there is no answer to
 * hand back.
 */
export function releaseGuardForCallId(
  seenCalls: Set<string>,
  callKeyByCallId: Map<string, string>,
  callId: string,
  readOutputCache?: ReadOutputCache,
): void {
  const key = callKeyByCallId.get(callId);
  if (key !== undefined) {
    seenCalls.delete(key);
    readOutputCache?.delete(key);
  }
}

/**
 * Release the guard for every read a write may have changed the answer to: reads
 * of the written file, whatever range they asked for, and everything that looks
 * across the tree (listings, searches, symbol lookups). Reads of other files keep
 * their cached answer.
 */
export function releaseReadsChangedByWrite(
  seenCalls: Set<string>,
  writtenPath: string,
  readOutputCache: ReadOutputCache,
): void {
  const written = posix.normalize(writtenPath);
  for (const key of [...seenCalls]) {
    const { name, args } = parseDupKey(key);
    const readsAnotherFile =
      name === 'read_file' && typeof args['path'] === 'string' && posix.normalize(args['path']) !== written;
    if (readsAnotherFile) continue;
    seenCalls.delete(key);
    readOutputCache.delete(key);
  }
}

function parseDupKey(key: string): { name: string; args: Record<string, unknown> } {
  const separator = key.indexOf('\0');
  return {
    name: key.slice(0, separator),
    args: JSON.parse(key.slice(separator + 1)) as Record<string, unknown>,
  };
}

/**
 * Stable, order-independent JSON serialization for args objects. Primitive
 * values and arrays are handled structurally; object keys are sorted.
 */
function stableJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(stableJsonStringify).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const pairs = keys.map((key) => JSON.stringify(key) + ':' + stableJsonStringify(obj[key]));
  return '{' + pairs.join(',') + '}';
}
