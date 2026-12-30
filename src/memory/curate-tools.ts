/**
 * The curate family's memory tools, and the only tools `memory.write` grants. A
 * model proposes; these decide. Each call is checked against the goal's own spec
 * and the log as it stands, goes through the same admission as any other lesson,
 * and leaves an event for everything it changes.
 */

import type { EventStore } from '../contract/events.js';
import type { Goal } from '../contract/goal.js';
import type { ToolImpl } from '../contract/tool.js';
import { admitMemory, memoryId, type AdmissionOutcome } from './admission.js';
import type { ContradictionJudge } from './contradiction-judge.js';
import { readConsolidationSpec, readPromotionSpec, type ConsolidationSpec } from './curation-spec.js';
import { foldMemoryLedger, namespaceOf, type MemoryNamespace } from './ledger.js';
import { formatLesson, lessonObjection, MAX_CLAIM_CHARS, MAX_EVIDENCE_CHARS, readLesson } from './lesson.js';
import { restates, retireInto, retirementObjection } from './retirement.js';

export interface CurateToolDeps {
  /** The per-project store. */
  store: EventStore;
  /** The home of the type and global layers; omitted, they live in `store`. */
  sharedStore?: EventStore;
  judge?: ContradictionJudge;
  /** The repo a project lesson is about when its spec does not say. */
  project?: string;
  /** Whether the goal may write only what is about `project`: see {@link reachObjection}. */
  confined?: boolean;
  now: () => number;
}

type ToolOutcome = { ok: boolean; output: string };

export function curateTools(deps: CurateToolDeps): ToolImpl[] {
  return [writeMemoryTool(deps), retireMemoryTool(deps)];
}

function writeMemoryTool(deps: CurateToolDeps): ToolImpl {
  return {
    def: {
      name: 'write_memory',
      description:
        'Write one memory into the namespace this goal was given. When consolidating, `replaces` names the two ' +
        'or more memories the claim stands in for, and they are retired once it is written. When promoting, ' +
        'write the lesson you were given, reworded only for clarity.',
      parameters: {
        type: 'object',
        properties: {
          claim: { type: 'string', maxLength: MAX_CLAIM_CHARS, description: 'One fact, stated so it can be checked.' },
          evidence: {
            type: 'string',
            maxLength: MAX_EVIDENCE_CHARS,
            description: 'What shows it, drawn from the evidence you were given.',
          },
          replaces: {
            type: 'array',
            items: { type: 'string' },
            description: 'Ids of the memories this one stands in for. Required when consolidating.',
          },
        },
        required: ['claim', 'evidence'],
      },
    },
    async execute(goal, args) {
      const lesson = readLesson(args);
      const objection = lessonObjection(lesson);
      if (objection !== null) return refused(objection);
      const content = formatLesson(lesson);

      const consolidation = readConsolidationSpec(goal.spec);
      if (consolidation !== null) {
        const tooFar = reachObjection(deps, consolidation);
        if (tooFar !== null) return refused(tooFar);
        return writeDistillation(deps, goal, consolidation, content, stringsOf(args['replaces']));
      }

      const promotion = readPromotionSpec(goal.spec);
      if (promotion === null) return refused('this goal names no lesson and namespace to write');
      if (!restates(content, formatLesson(promotion.lesson))) return refused('the claim is not the lesson you were given');
      const place = placeOf(promotion, deps.project);
      const tooFar = reachObjection(deps, place);
      return tooFar === null ? describe(await admit(deps, goal, place, content)) : refused(tooFar);
    },
  };
}

async function writeDistillation(
  deps: CurateToolDeps,
  goal: Goal,
  spec: ConsolidationSpec,
  content: string,
  replaces: string[],
): Promise<ToolOutcome> {
  if (replaces.length < 2) return refused('a consolidated memory must replace at least two memories');
  if (!areInDossier(spec, replaces)) return refused('`replaces` names a memory you were not given');

  // Checked before the write, so a merge the rules forbid leaves nothing behind.
  const store = storeFor(deps, spec);
  const id = memoryId(spec, content);
  const sources = replaces.filter((source) => source !== id);
  const ledger = foldMemoryLedger(await store.list());
  const existing = ledger.active.find((record) => record.pointer.id === id)?.pointer;
  const survivor = existing ?? { ...namespaceOf(spec), id, content, provenance: 'provisional' as const };
  const objection = retirementObjection(ledger, sources, survivor);
  if (objection !== null) return refused(objection);

  const outcome = await admit(deps, goal, spec, content, sources);
  if (outcome.kind === 'held') return describe(outcome);
  const late = await retireInto({ store, ids: sources, into: outcome.id, goalId: goal.id, now: deps.now });
  return late === null
    ? { ok: true, output: `Written as ${outcome.id}. Retired into it: ${sources.join(', ')}.` }
    : refused(`${outcome.id} is written, but nothing was retired: ${late}`);
}

function retireMemoryTool(deps: CurateToolDeps): ToolImpl {
  return {
    def: {
      name: 'retire_memory',
      description:
        'Retire a memory that another one already covers. The survivor must say the same thing and be trusted at ' +
        'least as far. The retired text stays in the log.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The memory to retire.' },
          into: { type: 'string', description: 'The memory that already says it.' },
        },
        required: ['id', 'into'],
      },
    },
    async execute(goal, args) {
      const spec = readConsolidationSpec(goal.spec);
      if (spec === null) return refused('only a consolidation retires memories');
      const tooFar = reachObjection(deps, spec);
      if (tooFar !== null) return refused(tooFar);
      const [id, into] = [String(args['id'] ?? ''), String(args['into'] ?? '')];
      if (!areInDossier(spec, [id])) return refused('`id` names a memory you were not given');
      const objection = await retireInto({ store: storeFor(deps, spec), ids: [id], into, goalId: goal.id, now: deps.now });
      return objection === null ? { ok: true, output: `Retired ${id} into ${into}.` } : refused(objection);
    },
  };
}

function admit(
  deps: CurateToolDeps,
  goal: Goal,
  namespace: MemoryNamespace,
  content: string,
  replaces: string[] = [],
): Promise<AdmissionOutcome> {
  return admitMemory({
    store: storeFor(deps, namespace),
    judge: deps.judge,
    now: deps.now,
    goalId: goal.id,
    namespace: namespaceOf(namespace),
    content,
    replaces,
  });
}

function describe(outcome: AdmissionOutcome): ToolOutcome {
  switch (outcome.kind) {
    case 'admitted':
      return { ok: true, output: `Written as ${outcome.id}.` };
    case 'known':
      return { ok: true, output: `Already remembered as ${outcome.id}.` };
    case 'held':
      return refused(
        outcome.resolution === 'escalated'
          ? `it looks opposed to ${outcome.existingId}; a person has been asked to decide`
          : `it contradicts ${outcome.existingId}, which is trusted`,
      );
  }
}

/**
 * Why a confined goal may not write in this namespace, or null when it may. A
 * fleet serves repos of different owners, and a spec is written by a model that
 * has read one of them. What it writes about another repo, or for every repo,
 * would be read by someone else's jobs.
 */
function reachObjection(deps: CurateToolDeps, place: MemoryNamespace): string | null {
  if (deps.confined !== true) return null;
  const isOwn = place.layer === 'project' && place.namespace !== undefined && place.namespace === deps.project;
  return isOwn ? null : 'this job may write only what is about its own repo';
}

/** Where a promotion lands: the place its spec names, with this repo filling in an unnamed project. */
function placeOf(promotion: MemoryNamespace, project: string | undefined): MemoryNamespace {
  const unnamed = promotion.layer === 'project' && promotion.namespace === undefined && project !== undefined;
  return unnamed ? { layer: 'project', namespace: project } : namespaceOf(promotion);
}

function storeFor(deps: CurateToolDeps, namespace: MemoryNamespace): EventStore {
  return namespace.layer === 'project' ? deps.store : (deps.sharedStore ?? deps.store);
}

function areInDossier(spec: ConsolidationSpec, ids: readonly string[]): boolean {
  const given = new Set(spec.memories.map((entry) => entry.id));
  return ids.every((id) => given.has(id));
}

function stringsOf(value: unknown): string[] {
  const listed = Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  return [...new Set(listed)];
}

function refused(reason: string): ToolOutcome {
  return { ok: false, output: `Not done: ${reason}.` };
}
