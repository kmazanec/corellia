import { describe, expect, it } from 'vitest';
import type { ChildPlan } from '../../src/contract/decision.js';
import { normalizeSplit, validateSplit } from '../../src/engine/split-validation.js';
import { leafTypeDef } from './stubs.js';
import { structuredSpecInput } from '../../src/library/input-contracts.js';

function child(spec: unknown): ChildPlan {
  return {
    localId: 'c1',
    type: 'leaf',
    title: 'child',
    spec,
    dependsOn: [],
    scope: ['src/'],
    budgetShare: 1,
  };
}

describe('validateSplit input contracts', () => {
  it('rejects free-text child specs for typed child goal types', () => {
    const def = leafTypeDef({
      name: 'leaf',
      inputSchema: { type: 'object' },
      validateInput: structuredSpecInput,
    });

    const result = validateSplit([child('raw child intent')], (type) =>
      type === 'leaf' ? def : undefined,
    );

    expect(result).toContain('invalid input');
    expect(result).toContain('only deliver-intent accepts free-text input');
  });

  it('accepts structured child specs', () => {
    const def = leafTypeDef({
      name: 'leaf',
      inputSchema: { type: 'object' },
      validateInput: structuredSpecInput,
    });

    const result = validateSplit([child({ objective: 'build typed child' })], (type) =>
      type === 'leaf' ? def : undefined,
    );

    expect(result).toBeNull();
  });
});

describe('normalizeSplit', () => {
  const types = new Map([
    ['implement', leafTypeDef({ name: 'implement' })],
    ['judge-acceptance', leafTypeDef({ name: 'judge-acceptance', kind: 'judge' })],
    ['judge-integration', leafTypeDef({ name: 'judge-integration', kind: 'judge' })],
  ]);
  const resolve = (type: string) => types.get(type);
  const plan = (localId: string, type: string, dependsOn: string[] = []): ChildPlan => ({
    ...child({ objective: localId }),
    localId,
    type,
    dependsOn,
    budgetShare: 0.25,
  });

  it('drops judge children, which would be handed no work to judge', () => {
    const children = normalizeSplit(
      [plan('build', 'implement'), plan('accept', 'judge-acceptance', ['build']), plan('integrate', 'judge-integration', ['accept'])],
      resolve,
    );
    expect(children.map((c) => c.localId)).toEqual(['build']);
    expect(validateSplit(children, resolve)).toBeNull();
  });

  it('keeps the order a split asked for when a judge sat between two builds', () => {
    const children = normalizeSplit(
      [plan('a', 'implement'), plan('check', 'judge-acceptance', ['a']), plan('b', 'implement', ['check', 'a'])],
      resolve,
    );
    expect(children.map((c) => [c.localId, c.dependsOn])).toEqual([['a', []], ['b', ['a']]]);
  });

  it('survives judges that depend on each other', () => {
    const children = normalizeSplit(
      [plan('x', 'judge-acceptance', ['y']), plan('y', 'judge-integration', ['x']), plan('b', 'implement', ['x'])],
      resolve,
    );
    expect(children.map((c) => [c.localId, c.dependsOn])).toEqual([['b', []]]);
  });

  it('leaves nothing for a split made only of judges, which validation then refuses', () => {
    const children = normalizeSplit([plan('accept', 'judge-acceptance')], resolve);
    expect(validateSplit(children, resolve)).toContain('producing child');
  });
});
