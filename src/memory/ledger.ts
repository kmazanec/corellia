/**
 * The state of memory, folded from the event log. One fold serves retrieval,
 * promotion, consolidation, and the operator, so all of them agree on what is
 * remembered, how far it is trusted, and why anything is gone.
 *
 * Nothing is lost by a fold: a retired memory keeps its pointer and its reason,
 * read back from the events that wrote and retired it.
 */

import type { EventStore, FactoryEvent } from '../contract/events.js';
import type { MemoryPointer } from '../contract/goal.js';
import type { MemoryQueryContext, MemoryView } from '../contract/memory.js';
import { lexicalRelevance, MAX_RETRIEVED, type RelevanceScorer } from './relevance.js';

/** Net credit at which a memory reads as a fact to rely on. */
const TRUSTED_AT = 2;
/** Net credit at which a memory is dropped. */
export const DECAYED_AT = -2;
/** Credit stops counting here, so a long good record cannot shield a memory that has gone stale. */
const MAX_STANDING = 4;

type MemoryEvent<T extends FactoryEvent['type']> = Extract<FactoryEvent, { type: T }>;
export type EvictionReason = MemoryEvent<'memory-evicted'>['reason'];
export type MemoryConflict = MemoryEvent<'memory-conflict'>;

export interface MemoryRecord {
  /** The pointer with its provenance as earned so far. */
  pointer: MemoryPointer;
  /** Successes minus failures of the goals that used it, bounded above. */
  standing: number;
  successes: number;
  failures: number;
  writtenAt: number;
  /** The goal that stated it. */
  goalId: string;
}

export interface RetiredMemory {
  pointer: MemoryPointer;
  reason: EvictionReason;
  at: number;
  supersededBy?: string;
}

export interface MemoryLedger {
  /** Memories eligible for injection, in the order they were written. */
  active: MemoryRecord[];
  retired: RetiredMemory[];
  conflicts: MemoryConflict[];
}

/** A layer and its namespace: the set of memories a claim can duplicate or contradict. */
export interface MemoryNamespace {
  layer: MemoryPointer['layer'];
  namespace?: string;
}

/** The namespace alone, from anything that carries one. */
export function namespaceOf(source: MemoryNamespace): MemoryNamespace {
  return { layer: source.layer, ...(source.namespace !== undefined ? { namespace: source.namespace } : {}) };
}

/** The name an operator reads a namespace by, such as `type implement` or `global`. */
export function describeNamespace(source: MemoryNamespace): string {
  return source.namespace === undefined ? source.layer : `${source.layer} ${source.namespace}`;
}

export function sameNamespace(a: MemoryNamespace, b: MemoryNamespace): boolean {
  return a.layer === b.layer && a.namespace === b.namespace;
}

export function foldMemoryLedger(events: readonly FactoryEvent[]): MemoryLedger {
  const active = new Map<string, MemoryRecord>();
  const retired: RetiredMemory[] = [];
  const conflicts: MemoryConflict[] = [];

  const retire = (id: string, at: number, reason: EvictionReason, supersededBy?: string): void => {
    const record = active.get(id);
    if (record === undefined) return;
    active.delete(id);
    retired.push({ pointer: record.pointer, reason, at, ...(supersededBy !== undefined ? { supersededBy } : {}) });
  };

  for (const event of events) {
    switch (event.type) {
      case 'memory-written':
        // Re-inserting moves a rewritten memory to the end: it is as new as its latest write.
        active.delete(event.pointer.id);
        active.set(event.pointer.id, freshRecord(event));
        break;
      case 'memory-reinforced': {
        const record = active.get(event.memoryId);
        if (record === undefined) break;
        const credited = creditedRecord(record, event.outcome);
        active.set(event.memoryId, credited);
        if (credited.standing <= DECAYED_AT) retire(event.memoryId, event.at, 'decayed');
        break;
      }
      case 'memory-evicted':
        retire(event.memoryId, event.at, event.reason, event.supersededBy);
        break;
      case 'memory-conflict':
        conflicts.push(event);
        break;
      default:
        break;
    }
  }

  return { active: [...active.values()], retired, conflicts };
}

/** The record after one more credit, with provenance following the standing. */
export function creditedRecord(record: MemoryRecord, outcome: 'success' | 'failure'): MemoryRecord {
  const succeeded = outcome === 'success';
  const standing = Math.min(MAX_STANDING, record.standing + (succeeded ? 1 : -1));
  return {
    ...record,
    standing,
    successes: record.successes + (succeeded ? 1 : 0),
    failures: record.failures + (succeeded ? 0 : 1),
    pointer: { ...record.pointer, provenance: standing >= TRUSTED_AT ? 'trusted' : 'provisional' },
  };
}

function freshRecord(event: MemoryEvent<'memory-written'>): MemoryRecord {
  return {
    pointer: { ...event.pointer },
    standing: event.pointer.provenance === 'trusted' ? TRUSTED_AT : 0,
    successes: 0,
    failures: 0,
    writtenAt: event.at,
    goalId: event.goalId,
  };
}

/**
 * The retrieval view over a log. A query returns the active memories whose layer
 * is eligible for the asking goal and whose content the scorer finds relevant:
 * best score first, then trusted before provisional, then newest.
 */
export function projectMemory(
  events: readonly FactoryEvent[],
  options: { relevance?: RelevanceScorer } = {},
): MemoryView {
  const relevance = options.relevance ?? lexicalRelevance;
  const { active } = foldMemoryLedger(events);

  return {
    async query(topic: string, scope: string[], ctx?: MemoryQueryContext): Promise<MemoryPointer[]> {
      const eligible = active.filter((record) => layerEligible(record.pointer, ctx)).reverse();
      const scores = await relevance({ topic, scope }, eligible.map((record) => record.pointer.content));
      return eligible
        .map((record, index) => ({ pointer: record.pointer, writtenAt: record.writtenAt, score: scores[index] ?? 0 }))
        .filter((candidate) => candidate.score > 0)
        .sort(
          (a, b) => b.score - a.score || trustRank(b.pointer) - trustRank(a.pointer) || b.writtenAt - a.writtenAt,
        )
        .slice(0, MAX_RETRIEVED)
        .map((candidate) => ({ ...candidate.pointer }));
    },
  };
}

function trustRank(pointer: MemoryPointer): number {
  return pointer.provenance === 'trusted' ? 1 : 0;
}

/**
 * Whether a pointer's layer is eligible for a query. A `type` memory is how one
 * operation is done well, so it needs a query naming that goal-type (ADR-049). A
 * `project` memory is a fact about one repo: when both the memory and the query
 * name a repo, they must name the same one. `global` is always eligible.
 */
function layerEligible(pointer: MemoryPointer, ctx: MemoryQueryContext | undefined): boolean {
  switch (pointer.layer) {
    case 'type':
      return ctx?.goalType !== undefined && pointer.namespace === ctx.goalType;
    case 'project':
      return pointer.namespace === undefined || ctx?.project === undefined || pointer.namespace === ctx.project;
    case 'global':
      return true;
  }
}

/**
 * The live view over the stores memory is kept in (ADR-049): the per-project log
 * and the shared one, or one store holding every layer. The logs are folded
 * together, so one ranking and one limit apply wherever a memory is kept. A
 * memory's id includes its layer and namespace, so ids do not meet across logs.
 */
export function memoryViewOver(stores: readonly EventStore[]): MemoryView {
  const distinct = [...new Set(stores)];
  return {
    async query(topic: string, scope: string[], ctx?: MemoryQueryContext): Promise<MemoryPointer[]> {
      const logs = await Promise.all(distinct.map((store) => store.list()));
      return projectMemory(logs.flat()).query(topic, scope, ctx);
    },
  };
}
