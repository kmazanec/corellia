/**
 * The memory half of a report, routed at the edge that receives it: what the goal
 * says it used is credited with how the goal turned out, and what it learned is
 * offered to the store. A report is routed once. A split forwards its children's
 * streams upward marked as routed, so an outer edge neither files a lesson twice
 * nor credits a memory once per level.
 */

import type { Brain } from '../contract/brain.js';
import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { Registry } from '../contract/goal-type.js';
import type { MemoryView } from '../contract/memory.js';
import type { Report } from '../contract/report.js';
import { admitMemory } from '../memory/admission.js';
import type { MemoryConfinement } from '../memory/confinement.js';
import { createContradictionJudge, type ContradictionJudge } from '../memory/contradiction-judge.js';
import { creditUsedMemories } from '../memory/credit.js';
import { repoKey } from '../memory/repo-key.js';
import { chooseMemoryLayer } from './memory-layer.js';
import { debitTreeState, type TreeState } from './tree-spend.js';

export interface MemoryRouting {
  /** The per-project store: the home of project-layer memory. */
  store: EventStore;
  /**
   * The shared store that outlives any one project (ADR-049), the home of the
   * type and global layers. Omitted, every layer lives in `store`.
   */
  sharedStore?: EventStore;
  /** Settles suspected contradictions; omitted, a suspected one waits for a person. */
  judge?: ContradictionJudge;
  /** The repo project-layer lessons are about, when it is known. */
  project?: string;
  /** Set when the tree may write only memory about `project` and any repo named here. */
  confined?: MemoryConfinement;
  now: () => number;
}

/** The routing one tree uses, with the judge's spend charged to that tree. */
export function memoryRoutingFor(
  deps: {
    store: EventStore;
    sharedStore?: EventStore | undefined;
    brain: Brain;
    registry: Registry;
    goldenCapture: boolean;
    now: () => number;
  },
  treeState: TreeState,
  repoRoot: string | undefined,
): MemoryRouting {
  const project = repoKey(repoRoot);
  return {
    store: deps.store,
    ...(deps.sharedStore !== undefined ? { sharedStore: deps.sharedStore } : {}),
    judge: createContradictionJudge({ ...deps, debitUsage: (usage) => debitTreeState(treeState, usage) }),
    ...(project !== undefined ? { project } : {}),
    now: deps.now,
  };
}

/** Route one report's credits, then its lessons, and return the lessons as stated without layer tags. */
export async function routeReportMemory(goal: Goal, report: Report, routing: MemoryRouting): Promise<string[]> {
  if (report.memoryRouted === true) return report.lessons;

  // Credits go first, so a lesson that contradicts a memory meets it at the standing
  // this goal's outcome leaves it with.
  await creditUsedMemories({
    stores: [routing.store, routing.sharedStore ?? routing.store],
    goalId: goal.id,
    memoriesUsed: report.memoriesUsed,
    outcome: report.blockers.length === 0 ? 'success' : 'failure',
    now: routing.now,
  });

  const lessons: string[] = [];
  for (const lesson of report.lessons) {
    const { layer, content } = chooseMemoryLayer(lesson);
    const namespace = layer === 'type' ? goal.type : layer === 'project' ? routing.project : undefined;
    await admitMemory({
      store: layer === 'project' ? routing.store : (routing.sharedStore ?? routing.store),
      judge: routing.judge,
      now: routing.now,
      goalId: goal.id,
      namespace: { layer, ...(namespace !== undefined ? { namespace } : {}) },
      content,
    });
    lessons.push(content);
  }
  return lessons;
}

/** A view whose every query names the repo, so facts about other repos in a shared log stay out. */
export function memoryForProject(memory: MemoryView, project: string | undefined): MemoryView {
  if (project === undefined) return memory;
  return { query: (topic, scope, ctx) => memory.query(topic, scope, { ...ctx, project }) };
}
