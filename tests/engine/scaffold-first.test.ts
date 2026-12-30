import { describe, expect, it } from 'vitest';
import type { ChildPlan } from '../../src/contract/decision.js';
import { emptyTargetShape, isEmptyTarget, sequenceScaffoldFirst } from '../../src/engine/decision/scaffold-first.js';
import { FIRST_COMMIT_SHA } from '../../src/engine/repo-bootstrap.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import type { TreeWorktree } from '../../src/engine/worktree.js';
import { buildRegistry, makeGoal } from './stubs.js';

const registry = createRegistry(starterTypes());
const goal = makeGoal({
  type: 'deliver-intent',
  parentId: null,
  declaredScripts: { setup: 'npm-script:setup', typecheck: 'npm-script:typecheck', test: 'npm-script:test' },
});

function child(localId: string, type: string, dependsOn: string[] = [], over: Partial<ChildPlan> = {}): ChildPlan {
  return { localId, type, title: localId, spec: {}, dependsOn, scope: ['src/'], budgetShare: 0.2, ...over };
}

function scaffold(dependsOn: string[] = [], over: Partial<ChildPlan> = {}): ChildPlan {
  return child('scaffold', 'scaffold-project', dependsOn, {
    scope: ['package.json', 'src/', 'tests/'],
    spec: {
      stack: 'TypeScript on Node',
      contract: { path: 'src/contract.ts', exports: ['Item'] },
      scripts: { install: 'setup', typecheck: 'typecheck', test: 'test' },
    },
    ...over,
  });
}

const sequence = (children: ChildPlan[]) => sequenceScaffoldFirst(children, { goal, emptyTarget: true, registry });
const edges = (children: ChildPlan[]) =>
  Object.fromEntries(sequence(children).children.map((c) => [c.localId, c.dependsOn]));

describe('sequenceScaffoldFirst', () => {
  it('leaves every split alone when the target has a project', () => {
    const children = [child('a', 'implement')];
    expect(sequenceScaffoldFirst(children, { goal, registry })).toEqual({ children, problem: null });
    expect(sequenceScaffoldFirst(children, { goal, emptyTarget: false, registry })).toEqual({ children, problem: null });
  });

  it('does nothing in a library that has no scaffold type', () => {
    const children = [child('a', 'implement')];
    expect(sequenceScaffoldFirst(children, { goal, emptyTarget: true, registry: buildRegistry([]) }).problem).toBeNull();
  });

  it('makes every later child wait for the scaffold, once', () => {
    expect(edges([scaffold(), child('a', 'implement'), child('b', 'open-pr', ['a', 'scaffold'])])).toEqual({
      scaffold: [],
      a: ['scaffold'],
      b: ['a', 'scaffold'],
    });
  });

  it('never makes the criteria, or anything the scaffold waits on, wait for it', () => {
    const children = [
      child('criteria', 'author-acceptance-criteria'),
      child('research', 'deep-research'),
      child('prd', 'write-prd', ['research']),
      scaffold(['prd']),
      child('a', 'implement', ['criteria']),
    ];
    expect(sequence(children).problem).toBeNull();
    expect(edges(children)).toEqual({
      criteria: [],
      research: [],
      prd: ['research'],
      scaffold: ['prd'],
      a: ['criteria', 'scaffold'],
    });
  });

  it('asks for a scaffold, with an example that its own contract accepts', () => {
    const { problem } = sequence([child('a', 'implement')]);
    expect(problem).toMatch(/exactly one scaffold-project child \(it has 0\)/);
    const example = JSON.parse(problem!.slice(problem!.indexOf('{'))) as ChildPlan;
    expect(registry.get('scaffold-project').validateInput?.(example.spec)).toBeNull();
    expect(sequence([scaffold([], { spec: example.spec, scope: example.scope })]).problem).toBeNull();
  });

  it('rejects two scaffolds', () => {
    expect(sequence([scaffold(), scaffold([], { localId: 'again' })]).problem).toMatch(/it has 2/);
  });

  it('rejects a build child ahead of the scaffold, even at a distance', () => {
    const children = [child('a', 'implement'), child('doc', 'write-prd', ['a']), scaffold(['doc'])];
    expect(sequence(children).problem).toMatch(/"a" builds on the scaffold/);
  });

  it('rejects a contract file outside the scaffold scope', () => {
    expect(sequence([scaffold([], { scope: ['package.json'] })]).problem).toMatch(/src\/contract\.ts/);
  });

  it('rejects script names the tree does not declare, and lists the ones it does', () => {
    const spec = {
      ...(scaffold().spec as object),
      scripts: { install: 'install', typecheck: 'typecheck', test: 'test' },
    };
    expect(sequence([scaffold([], { spec })]).problem).toMatch(/undeclared script\(s\) install; .*setup, typecheck, test/);
  });

  it('terminates on cyclic and unknown dependencies, leaving them to split validation', () => {
    const children = [scaffold(['prd']), child('prd', 'write-prd', ['scaffold', 'ghost'])];
    expect(sequence(children).problem).toBeNull();
  });
});

describe('isEmptyTarget', () => {
  const at = (baseSha: string) => ({ baseSha }) as TreeWorktree;

  it('is true only for the root goal of a tree forked from the bootstrap commit', () => {
    expect(isEmptyTarget(goal, at(FIRST_COMMIT_SHA))).toBe(true);
    expect(isEmptyTarget(makeGoal({ parentId: 'root' }), at(FIRST_COMMIT_SHA))).toBe(false);
    expect(isEmptyTarget(goal, at('a'.repeat(40)))).toBe(false);
    expect(isEmptyTarget(goal, undefined)).toBe(false);
  });

  it('tells the decide prompt which scripts the scaffold can make green', () => {
    expect(emptyTargetShape(goal)).toContain('setup, typecheck, test');
  });
});
