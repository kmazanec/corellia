/**
 * Where the control plane reads the event log from.
 *
 * An {@link EventSource} reads the log once through and then follows it. `seq`
 * is the store's own position for an event (the Postgres `bigserial id`), which
 * doubles as the SSE `Last-Event-ID`. The control plane never writes through a
 * source: the log is the factory's record (ADR-003), and everything the console
 * holds is derived from it.
 */

import type { FactoryEvent } from '../factory.js';

export interface StoredEvent {
  seq: number;
  event: FactoryEvent;
}

/**
 * How far behind the newest `seq` an event may still turn up.
 *
 * Postgres numbers a row when it is written and shows it when its transaction
 * commits, so a row can appear after others with higher numbers. It is late by
 * what the rest of the log gains between the two. Whatever appends an event does
 * so in its own statement or a few statements before its transaction commits, so
 * that is milliseconds, and a thousand events is many seconds of the busiest
 * fleet. One later still would be missing from what the console shows until it
 * restarts, and never from the log.
 */
export const LATE_WINDOW = 1000;

export interface EventSource {
  /**
   * Up to `limit` events it has not given before, or none when there is nothing
   * new. They ascend by `seq`, but one that was written before and appeared late
   * has a lower `seq` than some given earlier.
   */
  next(limit: number): Promise<StoredEvent[]>;
  close(): Promise<void>;
}

/** An in-process source, for tests and for feeding a fixed log in development. */
export class MemoryEventSource implements EventSource {
  readonly #events: StoredEvent[] = [];
  #given = 0;

  constructor(events: readonly FactoryEvent[] = []) {
    for (const e of events) this.push(e);
  }

  push(event: FactoryEvent, seq = this.#events.length + 1): StoredEvent {
    const stored = { seq, event };
    this.#events.push(stored);
    return stored;
  }

  async next(limit: number): Promise<StoredEvent[]> {
    const page = this.#events.slice(this.#given, this.#given + limit);
    this.#given += page.length;
    return page;
  }

  async close(): Promise<void> {}
}
