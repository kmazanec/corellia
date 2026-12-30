import type { EventStore } from '../contract/events.js';

const tails = new WeakMap<EventStore, Promise<unknown>>();

/**
 * Run a read-then-append on a store without another one from this process
 * interleaving. Memory writes check the log before they append to it, and
 * children finish concurrently, so the two steps must act as one. Not
 * re-entrant: work already holding a store must not ask for it again.
 */
export function exclusively<T>(store: EventStore, work: () => Promise<T>): Promise<T> {
  const previous = tails.get(store) ?? Promise.resolve();
  const run = previous.then(work, work);
  tails.set(store, run.catch(() => undefined));
  return run;
}
