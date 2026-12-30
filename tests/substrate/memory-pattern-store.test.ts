import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import type { PatternStore } from '../../src/contract/pattern.js';
import { describePatternStoreContract } from './pattern-store-contract.js';

describePatternStoreContract('in memory', async () => {
  let current: PatternStore = new InMemoryPatternStore();
  return {
    // A process starts from what the log says, so a seeded row comes in the same way.
    store: {
      match: (goalShape) => current.match(goalShape),
      find: (shape) => current.find(shape),
      record: (shape, outcome) => current.record(shape, outcome),
      promote: (shape, to) => current.promote(shape, to),
      list: () => current.list(),
    },
    seed: async (row) => {
      current = InMemoryPatternStore.fromMemos([...(await current.list()), row]);
    },
    close: async () => undefined,
  };
});
