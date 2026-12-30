/**
 * The split-memo store of a worker that serves many repos: a job matches and
 * records only its own repo's memos (ADR-064).
 *
 * A memo's shape says what kind of goal it was, not where, and its decision
 * holds the titles, specs, and paths of the goals it split into. So the repo is
 * put in front of the shape: `acme/widgets: <shape>`. `corellia patterns` lists
 * the memos that way, and `corellia trust` takes them that way.
 */

import type { PatternStore, SplitMemo } from '../contract/pattern.js';

export class RepoPatternStore implements PatternStore {
  readonly #inner: PatternStore;
  #repo: string | null = null;

  constructor(inner: PatternStore) {
    this.#inner = inner;
  }

  /** The repo whose memos to use until told otherwise; null for none, when every call fails. */
  scopeTo(repo: string | null): void {
    this.#repo = repo;
  }

  async match(shape: string): Promise<SplitMemo | null> {
    const memo = await this.#inner.match(this.#key(shape));
    return memo && { ...memo, shape };
  }

  async record(shape: string, decision: SplitMemo['decision'], outcome: 'success' | 'failure'): Promise<void> {
    await this.#inner.record(this.#key(shape), decision, outcome);
  }

  async promote(shape: string, to: SplitMemo['status']): Promise<void> {
    await this.#inner.promote(this.#key(shape), to);
  }

  async list(): Promise<SplitMemo[]> {
    const prefix = this.#key('');
    const memos = (await this.#inner.list()).filter((memo) => memo.shape.startsWith(prefix));
    return memos.map((memo) => ({ ...memo, shape: memo.shape.slice(prefix.length) }));
  }

  #key(shape: string): string {
    if (this.#repo === null) throw new Error('no repo is set for the split memos');
    return `${this.#repo}: ${shape}`;
  }
}
