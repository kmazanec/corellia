/**
 * The Postgres event source: a cursor over `corellia_events` by `id`, which goes
 * back for the ids it passed over ({@link LATE_WINDOW}). Rows whose payload fails
 * the factory's event parser are skipped, never surfaced half-typed.
 */

import { asc, gt, inArray, or } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaEvents } from '../db/schema.js';
import { openPool, parseFactoryEvent } from '../factory.js';
import { LATE_WINDOW, type EventSource, type StoredEvent } from './event-source.js';

export class PgEventSource implements EventSource {
  readonly #pool: pg.Pool;
  readonly #ownsPool: boolean;
  readonly #db: NodePgDatabase;
  /** The highest id read. */
  #cursor = 0;
  /**
   * Ids below the cursor that no row was seen with, lowest first. Each is a row
   * not committed yet, or one that never will be, and is asked for until the
   * cursor is {@link LATE_WINDOW} past it.
   */
  readonly #missing = new Set<number>();

  constructor(connectionStringOrPool: string | pg.Pool) {
    this.#ownsPool = typeof connectionStringOrPool === 'string';
    this.#pool = typeof connectionStringOrPool === 'string' ? openPool(connectionStringOrPool) : connectionStringOrPool;
    this.#db = drizzle(this.#pool);
  }

  async next(limit: number): Promise<StoredEvent[]> {
    for (;;) {
      const { id, payload } = corelliaEvents;
      const rows = await this.#db
        .select({ id, payload })
        .from(corelliaEvents)
        .where(or(gt(id, this.#cursor), this.#missing.size === 0 ? undefined : inArray(id, [...this.#missing])))
        .orderBy(asc(id))
        .limit(limit);
      if (rows.length === 0) return [];
      for (const row of rows) this.#pass(row.id);
      const events = rows.flatMap((row) => {
        const event = parseFactoryEvent(row.payload);
        return event ? [{ seq: row.id, event }] : [];
      });
      if (events.length > 0) return events;
    }
  }

  async close(): Promise<void> {
    if (this.#ownsPool) await this.#pool.end();
  }

  #pass(id: number): void {
    if (this.#missing.delete(id)) return;
    for (let skipped = Math.max(this.#cursor + 1, id - LATE_WINDOW); skipped < id; skipped++) this.#missing.add(skipped);
    this.#cursor = id;
    for (const old of this.#missing) {
      if (old >= id - LATE_WINDOW) break;
      this.#missing.delete(old);
    }
  }
}
