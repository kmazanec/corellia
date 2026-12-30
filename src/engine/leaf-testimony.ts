/**
 * What a leaf says about memory: which injected memories changed what it did, and
 * what it learned that a later goal would want to know. The leaf states both
 * through one engine-local tool while it works, so an artifact stays exactly the
 * artifact and a brain that says nothing needs no change.
 *
 * Silence is the normal answer. A memory nobody names is not credited, and most
 * goals teach nothing worth keeping.
 */

import type { GoalTypeDef } from '../contract/goal-type.js';
import type { MemoryPointer } from '../contract/goal.js';
import type { ToolDef } from '../contract/tool.js';
import { formatLesson, lessonObjection, MAX_CLAIM_CHARS, MAX_EVIDENCE_CHARS, readLesson } from '../memory/lesson.js';

/** A goal that has more to teach than this is summarising, not teaching. */
export const MAX_LESSONS = 3;

export const REPORT_MEMORY_TOOL_DEF: ToolDef = {
  name: 'report_memory',
  description:
    'Say which injected memories you used and what this work taught you. Call it before you deliver, ' +
    'and only when there is something to say: naming no memory and stating no lesson is the normal case. ' +
    'Name a memory only if it changed what you did. State a lesson only if a later goal would get ' +
    'something wrong without it.',
  parameters: {
    type: 'object',
    properties: {
      used: {
        type: 'array',
        items: { type: 'string' },
        description: 'Labels of the injected memories that changed what you did, for example ["M1"].',
      },
      lessons: {
        type: 'array',
        maxItems: MAX_LESSONS,
        items: {
          type: 'object',
          properties: {
            claim: { type: 'string', maxLength: MAX_CLAIM_CHARS, description: 'One fact, stated so it can be checked.' },
            evidence: {
              type: 'string',
              maxLength: MAX_EVIDENCE_CHARS,
              description: 'What you saw that shows it: a file, a command and its result.',
            },
          },
          required: ['claim', 'evidence'],
        },
      },
    },
  },
};

/** Whether a type is asked. A type that writes memory itself has its own governed way to say things. */
export function statesTestimony(typeDef: GoalTypeDef): boolean {
  return !typeDef.grants.includes('memory.write');
}

/** The label a memory is shown under, so a leaf can name it without copying an id. */
export function memoryLabel(index: number): string {
  return `M${index + 1}`;
}

export interface LeafTestimony {
  /** Start an attempt: what a discarded attempt learned is discarded with it. */
  beginAttempt(): void;
  /** Take one `report_memory` call and answer it with what was kept and what was not. */
  record(args: Record<string, unknown>): { ok: boolean; reply: string };
  /** What the attempt that delivered said. */
  delivered(): { lessons: string[]; memoriesUsed: string[] };
  /** Every memory any attempt used, for a goal that ended without delivering. */
  usedInAnyAttempt(): string[];
}

export function createLeafTestimony(memories: readonly MemoryPointer[]): LeafTestimony {
  const idByName = new Map<string, string>();
  for (const [index, memory] of memories.entries()) {
    idByName.set(memoryLabel(index), memory.id);
    idByName.set(memory.id, memory.id);
  }
  const usedByGoal = new Set<string>();
  let usedByAttempt = new Set<string>();
  let lessons: string[] = [];

  return {
    beginAttempt() {
      usedByAttempt = new Set();
      lessons = [];
    },

    record(args) {
      const kept: string[] = [];
      const refused: string[] = [];

      for (const name of listOf(args['used'])) {
        const id = typeof name === 'string' ? idByName.get(name.trim()) : undefined;
        if (id === undefined) {
          refused.push('a name in `used` is not a memory you were given');
          continue;
        }
        usedByAttempt.add(id);
        usedByGoal.add(id);
        kept.push('one memory as used');
      }

      for (const raw of listOf(args['lessons'])) {
        const lesson = readLesson(raw);
        const text = formatLesson(lesson);
        if (lessons.includes(text)) continue;
        const objection =
          lessons.length >= MAX_LESSONS ? `${MAX_LESSONS} lessons are already recorded` : lessonObjection(lesson);
        if (objection !== null) {
          refused.push(`lesson not kept: ${objection}`);
          continue;
        }
        lessons.push(text);
        kept.push('one lesson');
      }

      const parts = [
        ...(kept.length > 0 ? [`Recorded: ${kept.join(', ')}.`] : []),
        ...(refused.length > 0 ? [`Not recorded: ${refused.join('; ')}.`] : []),
      ];
      return {
        ok: refused.length === 0,
        reply: parts.length > 0 ? parts.join(' ') : 'Nothing to record. That is fine; deliver your work.',
      };
    },

    delivered: () => ({ lessons: [...lessons], memoriesUsed: [...usedByAttempt] }),
    usedInAnyAttempt: () => [...usedByGoal],
  };
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
