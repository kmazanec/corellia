/**
 * The parts of a prompt that steer how a goal is split: the split that has worked
 * for goals of this shape, and the point of view of one scan candidate.
 *
 * Each returns nothing when the context has nothing to say, so a decision without
 * a pattern or a lens reads exactly as if neither existed.
 */

import type { BrainContext } from '../contract/brain.js';
import type { SplitPattern, SplitStep } from '../contract/pattern.js';
import { lensBrief } from '../library/scan-lenses.js';

export function lensSection(ctx: BrainContext): string {
  if (ctx.lens === undefined) return '';
  return (
    `POINT OF VIEW FOR THIS CANDIDATE (several candidates answer this goal, each from ` +
    `a different point of view, and the best one is kept):\n${lensBrief(ctx.lens)}\n\n`
  );
}

export function patternSection(ctx: BrainContext): string {
  const pattern = ctx.patternHint;
  if (pattern === undefined) return '';
  return pattern.status === 'trusted' ? signedPattern(pattern) : provisionalPattern(pattern);
}

function provisionalPattern(pattern: SplitPattern): string {
  return (
    `A SPLIT USED BEFORE (evidence, not a directive). Goals of this general shape were ` +
    `split into these steps before. ${record(pattern)}\n${stepLines(pattern.steps)}\n` +
    `Those were other jobs. Compare this split with the goal above: use it where it fits, ` +
    `and change it or set it aside where it does not. ${WHAT_IT_LEAVES_OPEN}`
  );
}

function signedPattern(pattern: SplitPattern): string {
  return (
    `THE SIGNED SPLIT for goals of this shape. A person has approved this structure. ` +
    `${record(pattern)}\n${stepLines(pattern.steps)}\n` +
    `If you split this goal, use these steps, with these types and in this order. Where a ` +
    `step has several children, one is enough when this goal needs only one. ${WHAT_IT_LEAVES_OPEN}`
  );
}

const WHAT_IT_LEAVES_OPEN =
  `It does not say whether this goal needs a split at all, and it holds goal types only: ` +
  `write every title, spec and scope from the goal above.\n\n`;

function record(pattern: SplitPattern): string {
  return `Trees that used it: ${pattern.successes} delivered, ${pattern.failures} failed.`;
}

function stepLines(steps: readonly SplitStep[]): string {
  return steps
    .map((step, index) => {
      const children = step.many ? `several ${step.type} children, side by side` : `one ${step.type} child`;
      const after =
        step.after.length === 0
          ? ''
          : `, after step${step.after.length === 1 ? '' : 's'} ${step.after.map((n) => n + 1).join(' and ')}`;
      return `  ${index + 1}. ${children}${after}`;
    })
    .join('\n');
}
