/**
 * The checks a commission makes binding. A script or capture the commission
 * itself declares is part of what it asked for, so every round is held to it
 * whether or not the author of the acceptance criteria cited it.
 *
 * Three things a tree may run are not binding: the engine's own defaults, a name
 * the commission lists in `optionalChecks`, and a script that only starts or
 * renders a capture, because a server that starts never exits 0.
 */

import type { CaptureDef } from '../contract/capture.js';
import type { Goal } from '../contract/goal.js';
import type { AcceptanceCheck, AcceptanceCriterion } from './acceptance-criteria.js';

type DeclaredChecks = Pick<Goal, 'declaredScripts' | 'declaredCaptures' | 'optionalChecks'>;

/**
 * The authored criteria with every binding check no criterion cites added at the
 * end. Nothing is added to an empty list: the commission's checks are held beside
 * the criteria and never stand in for them.
 */
export function withCommissionChecks(authored: AcceptanceCriterion[], goal: DeclaredChecks): AcceptanceCriterion[] {
  if (authored.length === 0) return authored;
  const cited = new Set(authored.map((criterion) => checkKey(criterion.check)));
  const taken = new Set(authored.map((criterion) => criterion.id));
  const added = bindingChecks(goal)
    .filter((check) => !cited.has(checkKey(check)))
    .map((check) => ({
      id: unusedId(checkKey(check), taken),
      claim: 'the commission declares this check, so it must pass',
      check,
    }));
  return [...authored, ...added];
}

/** Whether the commission itself holds the tree to this check. */
export function isBindingCheck(check: AcceptanceCheck, goal: DeclaredChecks): boolean {
  return bindingChecks(goal).some((binding) => checkKey(binding) === checkKey(check));
}

/**
 * What is wrong with an untrusted `optionalChecks` list, or null. A name that is
 * not declared is refused, because a misspelt one would leave its check binding.
 */
export function optionalChecksProblem(
  value: unknown,
  declared: Pick<Goal, 'declaredScripts' | 'declaredCaptures'>,
): string | null {
  if (!Array.isArray(value) || !value.every((name) => typeof name === 'string')) {
    return 'optionalChecks must be a list of declared script and capture names';
  }
  const names = new Set([
    ...Object.keys(declared.declaredScripts ?? {}),
    ...Object.keys(declared.declaredCaptures ?? {}),
  ]);
  const unknown = value.find((name) => !names.has(name));
  return unknown === undefined ? null : `optionalChecks names "${unknown}", which this commission does not declare`;
}

function bindingChecks(goal: DeclaredChecks): AcceptanceCheck[] {
  const captures = goal.declaredCaptures ?? {};
  const notBinding = new Set([
    ...(goal.optionalChecks ?? []),
    ...Object.values(captures).flatMap((capture) => captureScript(capture) ?? []),
  ]);
  return [
    ...Object.keys(goal.declaredScripts ?? {}).filter((script) => !notBinding.has(script)).map((script) => ({ script })),
    ...Object.keys(captures).filter((capture) => !(goal.optionalChecks ?? []).includes(capture)).map((capture) => ({ capture })),
  ];
}

function captureScript(capture: CaptureDef): string | undefined {
  return capture.kind === 'render-document' ? capture.renderScript : capture.startScript;
}

/** `declared-script:<name>` or `declared-capture:<name>`; a file check has its own key and is never binding. */
function checkKey(check: AcceptanceCheck): string {
  if ('script' in check) return `declared-script:${check.script}`;
  if ('capture' in check) return `declared-capture:${check.capture}`;
  return `file:${check.file}`;
}

/** `id`, or the first variant of it that is not taken. Authors pick their own ids, so any other criterion needs one apart from theirs. */
export function unusedId(id: string, taken: ReadonlySet<string>): string {
  return taken.has(id) ? unusedId(`${id}*`, taken) : id;
}
