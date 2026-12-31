/**
 * In a repo with no project in it, every build goal needs files that do not
 * exist: a manifest, a test runner, a contract to import. The first split must
 * therefore scaffold the project, and everything that builds must wait for it.
 * A prompt asks for that order; this gate makes it hold.
 */

import type { ChildPlan } from '../../contract/decision.js';
import type { Goal } from '../../contract/goal.js';
import type { Registry } from '../../contract/goal-type.js';
import { isInScope } from '../../library/checks.js';
import { SCAFFOLD_PROJECT, scaffoldSpecInput, type ScaffoldSpec } from '../../library/scaffold-spec.js';
import { FIRST_COMMIT_SHA } from '../repo-bootstrap.js';
import type { TreeWorktree } from '../worktree.js';

/** What the decide prompt is told about the repo when there is no project in it. */
export function emptyTargetShape(goal: Goal): string {
  return (
    'the target repo is EMPTY: one commit holding only a .gitignore. There is no manifest, ' +
    `no test runner, and no code to read. The split needs exactly one ${SCAFFOLD_PROJECT} child, ` +
    `and every child that builds depends on it. Declared scripts it can make green: ${declaredNames(goal)}.`
  );
}

const SCAFFOLD_EXAMPLE = JSON.stringify({
  type: SCAFFOLD_PROJECT,
  scope: ['package.json', 'package-lock.json', 'tsconfig.json', 'src/', 'tests/'],
  spec: {
    stack: '<language, runtime, test runner>',
    contract: { path: 'src/contract.ts', exports: ['YourType'] },
    scripts: { install: 'setup', typecheck: 'typecheck', test: 'test' },
  },
});

/**
 * Whether this is the root decision of a tree that forked from the bootstrap
 * commit. That commit is only ever made by an explicit greenfield commission, so
 * a small existing repo is never mistaken for an empty one.
 */
export function isEmptyTarget(goal: Goal, worktree: TreeWorktree | undefined): boolean {
  return goal.parentId === null && worktree?.baseSha === FIRST_COMMIT_SHA;
}

/**
 * Hold a split against an empty target to "scaffold first". The missing edges are
 * mechanical, so they are added rather than bounced; a missing, duplicated, or
 * inverted scaffold is a decision, so it comes back as a problem for the re-decide.
 *
 * Children the scaffold itself waits on (research, a PRD) keep their place, as
 * does the acceptance-criteria child, which is minted from the intent before any
 * code exists.
 */
export function sequenceScaffoldFirst(
  children: ChildPlan[],
  opts: { goal: Goal; emptyTarget?: boolean; registry: Registry },
): { children: ChildPlan[]; problem: string | null } {
  const { goal, registry } = opts;
  if (opts.emptyTarget !== true || !registry.has(SCAFFOLD_PROJECT)) return { children, problem: null };
  const fail = (problem: string) => ({ children, problem });

  const scaffolds = children.filter((child) => child.type === SCAFFOLD_PROJECT);
  const scaffold = scaffolds[0];
  if (scaffold === undefined || scaffolds.length > 1) {
    return fail(
      `The target repo is empty, so the split must have exactly one ${SCAFFOLD_PROJECT} child ` +
        `(it has ${scaffolds.length}), e.g. ${SCAFFOLD_EXAMPLE}`,
    );
  }
  if (scaffoldSpecInput(scaffold.spec) === null) {
    const { contract, scripts } = scaffold.spec as ScaffoldSpec;
    if (!isInScope(contract.path, scaffold.scope)) {
      return fail(`Child "${scaffold.localId}" must have its contract file "${contract.path}" in its scope`);
    }
    const undeclared = Object.values(scripts).filter((name) => !(name in (goal.declaredScripts ?? {})));
    if (undeclared.length > 0) {
      return fail(
        `Child "${scaffold.localId}" names undeclared script(s) ${undeclared.join(', ')}; ` +
          `this tree declares: ${declaredNames(goal)}`,
      );
    }
  }

  const before = ancestors(scaffold, children);
  const family = (child: ChildPlan) => (registry.has(child.type) ? registry.get(child.type).family : undefined);
  const inverted = children.find((child) => before.has(child.localId) && family(child) === 'build');
  if (inverted !== undefined) {
    return fail(`Child "${inverted.localId}" builds on the scaffold, so "${scaffold.localId}" cannot depend on it`);
  }

  const waits = (child: ChildPlan): boolean =>
    child !== scaffold &&
    !before.has(child.localId) &&
    !child.dependsOn.includes(scaffold.localId) &&
    !(registry.has(child.type) && registry.get(child.type).mintsAcceptanceChecks === true);
  return {
    children: children.map((child) =>
      waits(child) ? { ...child, dependsOn: [...child.dependsOn, scaffold.localId] } : child,
    ),
    problem: null,
  };
}

function declaredNames(goal: Goal): string {
  return Object.keys(goal.declaredScripts ?? {}).join(', ') || '(none)';
}

/** The local ids `child` waits on, directly or through others; never its own, even in a cycle. */
function ancestors(child: ChildPlan, children: ChildPlan[]): Set<string> {
  const byId = new Map(children.map((c) => [c.localId, c]));
  const seen = new Set<string>([child.localId]);
  const queue = [...child.dependsOn];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(byId.get(id)?.dependsOn ?? []));
  }
  seen.delete(child.localId);
  return seen;
}
