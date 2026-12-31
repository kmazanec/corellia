/**
 * Retiring memories into another that says the same thing. The rules are checked
 * here, not asked of the model that proposes the merge: a memory leaves only for
 * one in its own namespace, on its own subject, that does not say the opposite,
 * and that is trusted at least as far.
 */

import type { EventStore } from '../contract/events.js';
import type { MemoryPointer } from '../contract/goal.js';
import { opposesOnItsFace, suspectContradiction } from './conflict-screen.js';
import { activeRecord } from './conflicts.js';
import { exclusively } from './exclusive.js';
import { foldMemoryLedger, sameNamespace, type MemoryLedger } from './ledger.js';
import { parseLesson } from './lesson.js';
import { claimTerms, sharedCount } from './terms.js';

/** The part of the shorter claim two claims must share to be one subject. */
const MIN_SUBJECT_OVERLAP = 0.4;

/** Whether two claims are about the same thing and do not oppose each other. */
export function restates(content: string, other: string): boolean {
  const [a, b] = [parseLesson(content).claim, parseLesson(other).claim];
  const [termsA, termsB] = [claimTerms(a), claimTerms(b)];
  const shared = sharedCount(termsA, termsB);
  const smaller = Math.min(termsA.size, termsB.size);
  return shared >= Math.min(2, smaller) && shared / smaller >= MIN_SUBJECT_OVERLAP && !opposesOnItsFace(suspectContradiction(a, b));
}

/** Why these memories may not be retired into `survivor`, or null when they may. */
export function retirementObjection(
  ledger: MemoryLedger,
  ids: readonly string[],
  survivor: Pick<MemoryPointer, 'id' | 'layer' | 'namespace' | 'content' | 'provenance'>,
): string | null {
  for (const id of ids) {
    const record = activeRecord(ledger, id);
    if (record === undefined) return `${id} is not in force`;
    if (id === survivor.id) return `${id} cannot be retired into itself`;
    if (!sameNamespace(record.pointer, survivor)) return `${id} belongs to another namespace`;
    if (record.pointer.provenance === 'trusted' && survivor.provenance !== 'trusted') {
      return `${id} is trusted and may only be retired into another trusted memory; retire the others into it instead`;
    }
    if (!restates(survivor.content, record.pointer.content)) return `${id} does not say the same thing`;
  }
  return null;
}

/**
 * Retire memories into one already in force, recording an eviction for each. The
 * survivor is in the log before anything leaves, so a crash part way leaves a
 * duplicate, never a gap. Returns the objection when the rules forbid it, and
 * then retires nothing.
 */
export async function retireInto(params: {
  store: EventStore;
  ids: readonly string[];
  into: string;
  goalId: string;
  now: () => number;
}): Promise<string | null> {
  return exclusively(params.store, async () => {
    const ledger = foldMemoryLedger(await params.store.list());
    const survivor = activeRecord(ledger, params.into);
    if (survivor === undefined) return `${params.into} is not in force`;
    const objection = retirementObjection(ledger, params.ids, survivor.pointer);
    if (objection !== null) return objection;
    for (const memoryId of params.ids) {
      await params.store.append({
        type: 'memory-evicted',
        at: params.now(),
        goalId: params.goalId,
        memoryId,
        reason: 'consolidated',
        supersededBy: params.into,
      });
    }
    return null;
  });
}
