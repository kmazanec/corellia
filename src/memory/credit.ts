/**
 * Credit for memories a goal says it used: a goal that succeeded speaks for
 * them, one that was blocked or rejected speaks against them. Memories the goal
 * merely had in its prompt are not touched.
 */

import type { EventStore } from '../contract/events.js';
import { exclusively } from './exclusive.js';
import { creditedRecord, DECAYED_AT, foldMemoryLedger } from './ledger.js';

/**
 * Record one goal's outcome against the memories it used. Each memory is
 * credited once, in the store that holds it; an id no store holds as active (a
 * comprehension fact, or a memory retired meanwhile) is passed over. A failure
 * that takes a memory to the floor also records its eviction, so the log says
 * why it stopped being injected.
 */
export async function creditUsedMemories(params: {
  stores: readonly EventStore[];
  goalId: string;
  memoriesUsed: readonly string[];
  outcome: 'success' | 'failure';
  now: () => number;
}): Promise<void> {
  if (params.memoriesUsed.length === 0) return;
  const pending = new Set(params.memoriesUsed);

  for (const store of new Set(params.stores)) {
    await exclusively(store, async () => {
      const { active } = foldMemoryLedger(await store.list());
      for (const record of active.filter((candidate) => pending.has(candidate.pointer.id))) {
        const memoryId = record.pointer.id;
        pending.delete(memoryId);
        const at = params.now();
        await store.append({ type: 'memory-reinforced', at, goalId: params.goalId, memoryId, outcome: params.outcome });
        if (creditedRecord(record, params.outcome).standing <= DECAYED_AT) {
          await store.append({ type: 'memory-evicted', at, goalId: params.goalId, memoryId, reason: 'decayed' });
        }
      }
    });
  }
}
