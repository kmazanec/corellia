/**
 * Conflicts between memories, read back from the log and settled by a person.
 * A conflict policy could not decide leaves its candidate out of retrieval; the
 * conflict event carries the whole candidate, so nothing has to be learned again
 * when a person decides for it.
 */

import type { EventStore } from '../contract/events.js';
import type { MemoryPointer } from '../contract/goal.js';
import { exclusively } from './exclusive.js';
import { foldMemoryLedger, type MemoryConflict, type MemoryLedger, type MemoryRecord } from './ledger.js';

export interface OpenConflict {
  candidate: MemoryPointer;
  existing: MemoryRecord;
  reason: string;
  since: number;
}

/**
 * The conflicts waiting on a person: the latest word on the pair is `escalated`,
 * the existing memory is still in force, and the candidate has not since been
 * admitted another way.
 */
export function openConflicts(ledger: MemoryLedger): OpenConflict[] {
  const latest = new Map<string, MemoryConflict>();
  for (const conflict of ledger.conflicts) latest.set(pairKey(conflict.candidate.id, conflict.existingId), conflict);

  return [...latest.values()].flatMap((conflict) => {
    if (conflict.resolution !== 'escalated' || activeRecord(ledger, conflict.candidate.id) !== undefined) return [];
    const existing = activeRecord(ledger, conflict.existingId);
    return existing === undefined
      ? []
      : [{ candidate: conflict.candidate, existing, reason: conflict.reason, since: conflict.at }];
  });
}

/**
 * Whether a person's latest word on two claims was for the one in force. It holds
 * whichever of them was the candidate then, so a claim someone ruled out does not
 * come back by being learned again.
 */
export function ruledAgainst(ledger: MemoryLedger, claimId: string, standingId: string): boolean {
  const ruling = ledger.conflicts
    .filter((conflict) => conflict.decidedBy !== undefined)
    .filter(({ candidate, existingId }) =>
      candidate.id === claimId ? existingId === standingId : candidate.id === standingId && existingId === claimId,
    )
    .at(-1);
  if (ruling === undefined) return false;
  return ruling.resolution === (ruling.candidate.id === claimId ? 'kept-existing' : 'superseded');
}

/**
 * Whether a goal in another tree has contradicted this memory since a person last
 * ruled on it. One dissent may be a mistake; a second, independent one is
 * evidence.
 */
export function contradictedElsewhere(ledger: MemoryLedger, existingId: string, goalId: string): boolean {
  const about = ledger.conflicts.filter((conflict) => conflict.existingId === existingId);
  const lastRuling = about.map((conflict) => conflict.decidedBy !== undefined).lastIndexOf(true);
  return about.slice(lastRuling + 1).some((conflict) => rootOf(conflict.goalId) !== rootOf(goalId));
}

export type SettleResult = { ok: true; kept: string } | { ok: false; reason: string };

/**
 * Settle an open conflict as a person decided. Keeping the candidate retires the
 * existing memory before the candidate is written, so no moment has both in
 * force. The candidate starts provisional: a person said it is right, not that
 * it has proved useful.
 */
export async function settleConflict(params: {
  store: EventStore;
  candidateId: string;
  keep: 'candidate' | 'existing';
  by: string;
  goalId: string;
  now: () => number;
}): Promise<SettleResult> {
  const { store, goalId, by } = params;
  return exclusively(store, async () => {
    const open = openConflicts(foldMemoryLedger(await store.list())).filter(
      (conflict) => conflict.candidate.id === params.candidateId,
    );
    if (open.length === 0) return { ok: false, reason: `no open conflict holds "${params.candidateId}"` };

    const at = params.now();
    const candidate: MemoryPointer = { ...open[0]!.candidate, provenance: 'provisional' };
    for (const { existing } of open) {
      await store.append({
        type: 'memory-conflict',
        at,
        goalId,
        candidate,
        existingId: existing.pointer.id,
        resolution: params.keep === 'candidate' ? 'superseded' : 'kept-existing',
        reason: `${by} kept the ${params.keep} claim`,
        decidedBy: by,
      });
    }
    if (params.keep === 'existing') return { ok: true, kept: open[0]!.existing.pointer.id };

    for (const { existing } of open) {
      await store.append({
        type: 'memory-evicted',
        at,
        goalId,
        memoryId: existing.pointer.id,
        reason: 'contradicted',
        supersededBy: candidate.id,
      });
    }
    await store.append({ type: 'memory-written', at, goalId, pointer: candidate });
    return { ok: true, kept: candidate.id };
  });
}

export function activeRecord(ledger: MemoryLedger, id: string): MemoryRecord | undefined {
  return ledger.active.find((record) => record.pointer.id === id);
}

/** The tree a goal belongs to: child ids extend their parent's id with a slash. */
function rootOf(goalId: string): string {
  return goalId.split('/')[0]!;
}

function pairKey(candidateId: string, existingId: string): string {
  return JSON.stringify([candidateId, existingId]);
}
