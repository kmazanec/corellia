/**
 * In-memory pattern store: the reference implementation of PatternStore, and the
 * store a process running on a JSONL event log uses.
 *
 * Shares its semantics with PgPatternStore. What a goal is offered is decided by
 * the same function in both, and promotion requires an explicit call.
 */

import type { PatternStore, SplitMemo, SplitPattern } from '../contract/pattern.js';
import { assertPatternKey } from '../flywheel/pattern-key.js';
import { byKey, patternFor } from '../flywheel/standing.js';

export class InMemoryPatternStore implements PatternStore {
  readonly #memos = new Map<string, SplitMemo>();

  /**
   * Seed a store from memos projected off an event log. Used to rehydrate the
   * flywheel's memory when a process (daemon or CLI) starts against a JSONL log:
   * the durable record is the log, and this store is its in-memory view. The
   * goal's own decision, which the log holds, stays in the log. A memo whose key
   * cannot be read is listed and never offered.
   */
  static fromMemos(memos: readonly SplitMemo[]): InMemoryPatternStore {
    const store = new InMemoryPatternStore();
    for (const { shape, status, uses, successes, failures } of memos) {
      store.#memos.set(shape, { shape, status, uses, successes, failures });
    }
    return store;
  }

  async match(goalShape: string): Promise<SplitPattern | null> {
    return patternFor(goalShape, [...this.#memos.values()]);
  }

  async find(shape: string): Promise<SplitMemo | null> {
    return this.#memos.get(shape) ?? null;
  }

  async record(shape: string, outcome: 'success' | 'failure'): Promise<void> {
    assertPatternKey(shape);
    const memo = this.#memos.get(shape) ?? { shape, status: 'provisional', uses: 0, successes: 0, failures: 0 };
    this.#memos.set(shape, {
      ...memo,
      uses: memo.uses + 1,
      successes: memo.successes + (outcome === 'success' ? 1 : 0),
      failures: memo.failures + (outcome === 'failure' ? 1 : 0),
    });
  }

  /**
   * Move a memo to a trust plane.
   *
   * Promotion to `trusted` is a human-signoff step — the authority gap the
   * machine cannot close on its own. This method is the API that ceremony
   * calls; nothing in the engine calls it directly.
   */
  async promote(shape: string, to: 'provisional' | 'trusted'): Promise<void> {
    const existing = this.#memos.get(shape);
    if (existing !== undefined) {
      this.#memos.set(shape, { ...existing, status: to });
    }
  }

  async list(): Promise<SplitMemo[]> {
    return [...this.#memos.values()].sort(byKey);
  }
}
