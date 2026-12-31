/**
 * The key of a split memo: a goal shape and a split, written as one string that
 * can be read back into the pattern it stands for.
 *
 *   deliver-intent:production:area-code:list+text => author-acceptance-criteria, implement+(1), open-pr(2)
 *
 * reads: criteria first; then several `implement` children side by side, after
 * step 1; then one `open-pr`, after step 2. The key is the only description of a
 * pattern anywhere, so a store, a log line and a signature all name the same split.
 *
 * It holds goal-type names, positions, and the fixed words of a goal shape. A
 * child's title, spec, scope and local id never enter it.
 */

import type { ChildPlan } from '../contract/decision.js';
import type { SplitStep } from '../contract/pattern.js';
import { plannedChildren } from '../library/coverage.js';
import { GOAL_SHAPE_SOURCE } from './shape.js';

const KEY = new RegExp(`^(${GOAL_SHAPE_SOURCE}) => (\\S.*)$`);
const STEP = /^([A-Za-z][\w-]*)(\+)?(?:\((\d+(?:&\d+)*)\))?$/;

/**
 * The steps of a split. Children of one type that wait for the same steps are one
 * step, however many there are, and an edge another edge already implies is left
 * out. The order children were listed in and their local ids make no difference, and
 * neither does what the coverage gate added: that depends on what is known about the
 * repo that day.
 *
 * Empty when the children do not form a runnable order: a cycle, or a dependency
 * on a sibling that is not there.
 */
export function splitSteps(children: readonly ChildPlan[]): SplitStep[] {
  const steps: SplitStep[] = [];
  const stepOf = new Map<string, number>();
  let waiting = plannedChildren(children);

  while (waiting.length > 0) {
    const ready = waiting.filter((child) => child.dependsOn.every((id) => stepOf.has(id)));
    if (ready.length === 0) return [];

    const groups = new Map<string, { step: SplitStep; localIds: string[] }>();
    for (const child of ready) {
      const after = nearestSteps(child.dependsOn.map((id) => stepOf.get(id)!), steps);
      const name = renderStep({ type: child.type, many: false, after });
      const group = groups.get(name);
      if (group === undefined) {
        groups.set(name, { step: { type: child.type, many: false, after }, localIds: [child.localId] });
      } else {
        group.step.many = true;
        group.localIds.push(child.localId);
      }
    }
    for (const name of [...groups.keys()].sort()) {
      const { step, localIds } = groups.get(name)!;
      for (const id of localIds) stepOf.set(id, steps.length);
      steps.push(step);
    }
    waiting = waiting.filter((child) => !ready.includes(child));
  }
  return steps;
}

export function patternKey(goalShape: string, steps: readonly SplitStep[]): string {
  return `${goalShape} => ${renderSteps(steps)}`;
}

/** Read a key back, or null when the text is not one: a goal shape, then steps that each wait only for earlier ones. */
export function readPatternKey(key: string): { goalShape: string; steps: SplitStep[] } | null {
  const [, goalShape, split] = KEY.exec(key) ?? [];
  if (goalShape === undefined || split === undefined) return null;

  const steps: SplitStep[] = [];
  for (const part of split.split(', ')) {
    const [, type, many, after] = STEP.exec(part) ?? [];
    if (type === undefined) return null;
    const waitsFor = after === undefined ? [] : after.split('&').map((n) => Number(n) - 1);
    if (waitsFor.some((index) => index < 0 || index >= steps.length)) return null;
    steps.push({ type, many: many !== undefined, after: waitsFor });
  }
  return { goalShape, steps };
}

/** Throws unless `key` is a memo key, so nothing but a pattern can be stored as one. */
export function assertPatternKey(key: string): void {
  if (readPatternKey(key) === null) throw new Error('Refused to store a split memo: its key is not a goal shape and a split');
}

/** The steps as a person and the log read them, e.g. `characterize, implement+(1)`. */
export function renderSteps(steps: readonly SplitStep[]): string {
  return steps.map(renderStep).join(', ');
}

function renderStep(step: SplitStep): string {
  const after = step.after.length === 0 ? '' : `(${step.after.map((index) => index + 1).join('&')})`;
  return `${step.type}${step.many ? '+' : ''}${after}`;
}

/** The steps waited for, without those that another of them already waits for. */
function nearestSteps(waitsFor: readonly number[], steps: readonly SplitStep[]): number[] {
  const implied = new Set<number>();
  const queue = waitsFor.flatMap((index) => steps[index]!.after);
  for (let index = queue.pop(); index !== undefined; index = queue.pop()) {
    if (implied.has(index)) continue;
    implied.add(index);
    queue.push(...steps[index]!.after);
  }
  return [...new Set(waitsFor)].filter((index) => !implied.has(index)).sort((a, b) => a - b);
}
