/**
 * What a curate goal is given to work on. The spawner fixes the namespace and the
 * material in the goal's spec; the tools read it from there, so the model that
 * does the work cannot choose where its writes land.
 */

import type { InputValidator } from '../contract/goal-type.js';
import type { MemoryPointer } from '../contract/goal.js';
import { namespaceOf, sameNamespace, type MemoryLedger, type MemoryNamespace, type MemoryRecord } from './ledger.js';
import { parseLesson, readLesson, type Lesson } from './lesson.js';
import { claimTerms, sharedCount } from './terms.js';

/** One memory as a consolidation reads it: the claim, its evidence, and its record of use. */
export interface DossierEntry {
  id: string;
  claim: string;
  evidence: string;
  provenance: MemoryPointer['provenance'];
  successes: number;
  failures: number;
  statedBy: string;
}

/** The spec of a `consolidate-memory` goal. */
export interface ConsolidationSpec extends MemoryNamespace {
  memories: DossierEntry[];
}

/** The spec of a `promote-memory` goal. */
export interface PromotionSpec extends MemoryNamespace {
  lesson: Lesson;
}

/** The most memories one consolidation reads. */
const MAX_DOSSIER = 40;

const LAYERS: ReadonlySet<unknown> = new Set(['project', 'type', 'global']);

/**
 * The memories of a namespace, laid out for consolidation. When there are more
 * than fit, those with the closest neighbours are taken, since they are the ones
 * with something to merge.
 */
export function consolidationSpec(ledger: MemoryLedger, namespace: MemoryNamespace): ConsolidationSpec {
  const records = ledger.active.filter((record) => sameNamespace(record.pointer, namespace));
  return {
    ...namespaceOf(namespace),
    memories: closestTogether(records, MAX_DOSSIER).map((record) => ({
      id: record.pointer.id,
      ...parseLesson(record.pointer.content),
      provenance: record.pointer.provenance,
      successes: record.successes,
      failures: record.failures,
      statedBy: record.goalId,
    })),
  };
}

function closestTogether(records: readonly MemoryRecord[], limit: number): MemoryRecord[] {
  if (records.length <= limit) return [...records];
  const terms = records.map((record) => claimTerms(parseLesson(record.pointer.content).claim));
  const closeness = terms.map((own, index) =>
    Math.max(
      ...terms.map((other, at) =>
        at === index ? 0 : sharedCount(own, other) / Math.max(1, own.size + other.size - sharedCount(own, other)),
      ),
    ),
  );
  const chosen = new Set(
    records
      .map((_, index) => index)
      .sort((a, b) => closeness[b]! - closeness[a]!)
      .slice(0, limit),
  );
  return records.filter((_, index) => chosen.has(index));
}

export function readConsolidationSpec(spec: unknown): ConsolidationSpec | null {
  const namespace = readNamespace(spec);
  const memories = (spec as { memories?: unknown } | null)?.memories;
  if (namespace === null || !Array.isArray(memories)) return null;
  const wellFormed = memories.every((entry) => typeof (entry as DossierEntry | null)?.id === 'string');
  return wellFormed ? { ...namespace, memories: memories as DossierEntry[] } : null;
}

export function readPromotionSpec(spec: unknown): PromotionSpec | null {
  const namespace = readNamespace(spec);
  if (namespace === null) return null;
  const lesson = readLesson((spec as { lesson?: unknown }).lesson);
  return lesson.claim.length > 0 ? { ...namespace, lesson } : null;
}

/** The input contract of `consolidate-memory`. */
export const consolidationInput: InputValidator = (spec) =>
  readConsolidationSpec(spec) === null
    ? 'consolidate-memory needs { layer, namespace?, memories: [{ id, claim, evidence, … }] }, built from the log'
    : null;

function readNamespace(spec: unknown): MemoryNamespace | null {
  if (typeof spec !== 'object' || spec === null) return null;
  const { layer, namespace } = spec as Record<string, unknown>;
  if (!LAYERS.has(layer)) return null;
  // Type memory with no operation to belong to could never be retrieved.
  if (layer === 'type' && typeof namespace !== 'string') return null;
  if (typeof namespace !== 'string' || layer === 'global') return { layer: layer as MemoryNamespace['layer'] };
  // A repo is looked up by its name in lower case, however the spec wrote it.
  return { layer: layer as MemoryNamespace['layer'], namespace: layer === 'project' ? namespace.toLowerCase() : namespace };
}
