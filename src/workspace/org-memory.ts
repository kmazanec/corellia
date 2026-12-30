/**
 * The shared memory of a worker that serves many repos: the `type` and `global`
 * lessons that carry from one repo to the next (ADR-049) carry only between
 * repos of one org (ADR-064).
 */

import { join } from 'node:path';

import type { EventStore, FactoryEvent } from '../contract/events.js';
import { JsonlEventStore } from '../eventlog/jsonl-store.js';

export class OrgMemoryStore implements EventStore {
  readonly #dir: string;
  #current: EventStore | null = null;

  /** @param dir where the memories are kept, one file per org. */
  constructor(dir: string) {
    this.#dir = dir;
  }

  /** Use the memory of the org `orgId`, or of the operator for work no org owns. */
  open(orgId: string | null): void {
    const name = orgId === null ? 'operator' : `org-${encodeURIComponent(orgId)}`;
    this.#current = new JsonlEventStore(join(this.#dir, `${name}.jsonl`));
  }

  /** Use none until the next {@link open}; every call fails meanwhile. */
  close(): void {
    this.#current = null;
  }

  async append(event: FactoryEvent): Promise<void> {
    await this.#opened().append(event);
  }

  async list(filter?: { goalId?: string; type?: FactoryEvent['type'] }): Promise<FactoryEvent[]> {
    return this.#opened().list(filter);
  }

  #opened(): EventStore {
    if (this.#current === null) throw new Error("no org's memory is open");
    return this.#current;
  }
}
