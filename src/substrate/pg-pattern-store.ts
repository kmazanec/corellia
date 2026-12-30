/**
 * PostgreSQL-backed pattern store, shared by every worker of the factory.
 *
 * One row per memo, keyed by the memo's own key. The key is the whole pattern, so
 * a row holds nothing from the goals it was learned from. A table may also carry a
 * `decision` column with the text of one goal per row; nothing here reads or
 * writes it, and a row whose key cannot be read is listed and never offered.
 *
 * Promotion to `trusted` is a human-signoff operation: the factory offers a
 * `provisional` memo as evidence; nothing in the engine auto-promotes.
 */

import type pg from 'pg';
import type { PatternStore, SplitMemo, SplitPattern } from '../contract/pattern.js';
import { assertPatternKey } from '../flywheel/pattern-key.js';
import { byKey, patternFor } from '../flywheel/standing.js';
import { openPool } from './pg-pool.js';

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS corellia_patterns (
    shape      text     PRIMARY KEY,
    status     text     NOT NULL,
    uses       int      NOT NULL DEFAULT 0,
    successes  int      NOT NULL DEFAULT 0,
    failures   int      NOT NULL DEFAULT 0
  )
`;

const SELECT_MEMOS = 'SELECT shape, status, uses, successes, failures FROM corellia_patterns';

export class PgPatternStore implements PatternStore {
  readonly #pool: pg.Pool;
  readonly #ownsPool: boolean;

  constructor(connectionStringOrPool: string | pg.Pool) {
    if (typeof connectionStringOrPool === 'string') {
      this.#pool = openPool(connectionStringOrPool);
      this.#ownsPool = true;
    } else {
      this.#pool = connectionStringOrPool;
      this.#ownsPool = false;
    }
  }

  /**
   * Create the patterns table idempotently (IF NOT EXISTS).
   * Call once at startup before the first record or match.
   */
  async ensureSchema(): Promise<void> {
    await this.#pool.query(CREATE_TABLE);
  }

  async match(goalShape: string): Promise<SplitPattern | null> {
    const { rows } = await this.#pool.query<SplitMemo>(`${SELECT_MEMOS} WHERE starts_with(shape, $1)`, [goalShape]);
    return patternFor(goalShape, rows);
  }

  async find(shape: string): Promise<SplitMemo | null> {
    const { rows } = await this.#pool.query<SplitMemo>(`${SELECT_MEMOS} WHERE shape = $1`, [shape]);
    return rows[0] ?? null;
  }

  async record(shape: string, outcome: 'success' | 'failure'): Promise<void> {
    assertPatternKey(shape);
    await this.#pool.query(
      `INSERT INTO corellia_patterns (shape, status, uses, successes, failures)
         VALUES ($1, 'provisional', 1, $2, $3)
       ON CONFLICT (shape) DO UPDATE
         SET uses      = corellia_patterns.uses + 1,
             successes = corellia_patterns.successes + $2,
             failures  = corellia_patterns.failures  + $3`,
      [shape, outcome === 'success' ? 1 : 0, outcome === 'failure' ? 1 : 0],
    );
  }

  /**
   * Move a memo to a trust plane.
   *
   * Promotion to `trusted` is a human-signoff step — the authority gap the
   * machine cannot close on its own. This method is the API that ceremony
   * calls; nothing in the engine calls it directly.
   */
  async promote(shape: string, to: 'provisional' | 'trusted'): Promise<void> {
    await this.#pool.query(
      `UPDATE corellia_patterns SET status = $2 WHERE shape = $1`,
      [shape, to],
    );
  }

  async list(): Promise<SplitMemo[]> {
    const { rows } = await this.#pool.query<SplitMemo>(SELECT_MEMOS);
    return rows.sort(byKey);
  }

  /** End the pool. No-op when the pool was supplied externally. */
  async close(): Promise<void> {
    if (this.#ownsPool) {
      await this.#pool.end();
    }
  }
}
