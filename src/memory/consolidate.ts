/**
 * Running a consolidation: one namespace at a time, as an ordinary
 * `consolidate-memory` goal under the ordinary engine. The goal gets the
 * namespace's memories in its spec and a broker that holds the memory tools and
 * nothing else. It has no repo, no worktree, and no other write.
 *
 * The run is logged in the store that holds the namespace, so the record of what
 * was merged, and when, sits beside the memories it concerns.
 */

import { randomUUID } from 'node:crypto';
import type { Brain } from '../contract/brain.js';
import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { Registry } from '../contract/goal-type.js';
import { Broker } from '../engine/broker.js';
import { Engine } from '../engine/engine.js';
import { CONSOLIDATE_TYPE, namespaceStates, type NamespaceState } from './consolidation-due.js';
import { createContradictionJudge } from './contradiction-judge.js';
import { curateTools } from './curate-tools.js';
import { consolidationSpec, type ConsolidationSpec } from './curation-spec.js';
import { describeNamespace, foldMemoryLedger, namespaceOf, sameNamespace, type MemoryNamespace, type RetiredMemory } from './ledger.js';

/** What one consolidation may spend. Reading at most forty short claims costs far less. */
const CONSOLIDATION_CEILING_USD = 1;

export interface ConsolidationDeps {
  brain: Brain;
  registry: Registry;
  now?: () => number;
  spendCeilingUsd?: number;
}

export interface ConsolidationOutcome extends MemoryNamespace {
  goalId: string;
  /** Memories in force before and after. */
  before: number;
  after: number;
  /** What left, each with the reason and the memory that stands in for it. */
  retired: RetiredMemory[];
  /** Memories left unread because the namespace holds more than one run reads. */
  unread: number;
  /** Why the run did not finish; empty when it did. */
  blockers: string[];
}

/** Consolidate one namespace. Returns null, and runs nothing, when it holds fewer than two memories. */
export async function consolidateNamespace(
  store: EventStore,
  namespace: MemoryNamespace,
  deps: ConsolidationDeps,
): Promise<ConsolidationOutcome | null> {
  const now = deps.now ?? Date.now;
  const inNamespace = (entry: { pointer: MemoryNamespace }): boolean => sameNamespace(entry.pointer, namespace);

  const ledger = foldMemoryLedger(await store.list());
  const before = ledger.active.filter(inNamespace).length;
  if (before < 2) return null;
  const spec = consolidationSpec(ledger, namespace);
  const goal = consolidationGoal(spec, deps.spendCeilingUsd ?? CONSOLIDATION_CEILING_USD);

  const { registry, brain } = deps;
  const judge = createContradictionJudge({ brain, registry, store, now });
  const engine = new Engine({
    registry,
    brain,
    store,
    memory: { query: async () => [] },
    broker: new Broker({ root: process.cwd(), registry, store, tools: curateTools({ store, judge, now }) }),
    now,
  });
  const report = await engine.run(goal);

  const settled = foldMemoryLedger(await store.list());
  return {
    ...namespace,
    goalId: goal.id,
    before,
    after: settled.active.filter(inNamespace).length,
    retired: settled.retired.slice(ledger.retired.length).filter(inNamespace),
    unread: before - spec.memories.length,
    blockers: report.blockers,
  };
}

/**
 * Consolidate the namespaces of a store that are wanted, by default those that
 * are due. One at a time: each run reads the log the last one wrote. An operator
 * calls this through the CLI, and a scheduler can call it as it is.
 */
export async function consolidateStore(
  store: EventStore,
  deps: ConsolidationDeps,
  wanted: (state: NamespaceState) => boolean = (state) => state.due,
): Promise<ConsolidationOutcome[]> {
  const outcomes: ConsolidationOutcome[] = [];
  for (const state of namespaceStates(await store.list()).filter(wanted)) {
    const outcome = await consolidateNamespace(store, namespaceOf(state), deps);
    if (outcome !== null) outcomes.push(outcome);
  }
  return outcomes;
}

function consolidationGoal(spec: ConsolidationSpec, spendCeilingUsd: number): Goal {
  const place = describeNamespace(spec);
  return {
    // A slash would read as a parent's id, and a repo namespace contains one.
    id: `consolidate-${place.replace(/[^a-zA-Z0-9]+/g, '-')}-${randomUUID().slice(0, 8)}`,
    type: CONSOLIDATE_TYPE,
    parentId: null,
    title: `Consolidate the ${place} memories`,
    spec,
    intent: 'production',
    scope: [],
    budget: { attempts: 2, tokens: 60_000, toolCalls: 60, wallClockMs: 10 * 60_000 },
    memories: [],
    spendCeilingUsd,
  };
}
