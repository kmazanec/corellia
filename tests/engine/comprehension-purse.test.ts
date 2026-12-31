import { describe, expect, it } from 'vitest';

import type { ChildPlan } from '../../src/contract/decision.js';
import { affordableComprehension, comprehensionPurse } from '../../src/engine/comprehension-purse.js';
import { createTreeState, debitTreeState, hasReachedSpendCeiling } from '../../src/engine/tree-spend.js';

const HOUR = 3_600_000;
const plan = (type: string, localId: string): ChildPlan => ({ localId, type, title: localId, spec: {}, dependsOn: [], scope: [], budgetShare: 0.1 });
const maps = ['architecture', 'stack'].map((name) => plan('map-repo', name));
const dives = ['a', 'b', 'c', 'd'].map((name) => plan('deep-dive-region', name));
const spend = (costUsd: number) => ({ promptTokens: 0, completionTokens: 0, costUsd });

describe('what a tree may learn before its work', () => {
  it.each([
    ['the usual ceiling', 15, ['architecture', 'stack', 'a', 'b', 'c', 'd']],
    ['two dollars', 2, ['architecture', 'a']],
    ['one dollar', 1, ['a', 'b']],
    ['a quarter', 0.25, []],
  ])('is what a third of %s can be expected to pay for', (_, ceilingUsd, expected) => {
    const tree = createTreeState(ceilingUsd, HOUR);
    expect(affordableComprehension(tree, [...maps, ...dives], 0).map((p) => p.localId)).toEqual(expected);
  });

  it('shrinks with what is left of the tree, and with what it has already used', () => {
    const tree = createTreeState(15, HOUR);
    debitTreeState(tree, spend(14));
    expect(affordableComprehension(tree, maps, 0)).toEqual([]);

    const mapped = createTreeState(15, HOUR);
    debitTreeState(comprehensionPurse(mapped), spend(4.6));
    expect(affordableComprehension(mapped, [...maps, ...dives], 0).map((p) => p.localId)).toEqual(['a', 'b']);
  });

  it('has a third of the time left, and nothing when that is too little to read anything in', () => {
    const tree = createTreeState(15, HOUR);
    affordableComprehension(tree, maps, HOUR / 2);
    expect(comprehensionPurse(tree).deadline).toBe(HOUR / 2 + HOUR / 6);
    expect(affordableComprehension(createTreeState(15, 5 * 60_000), maps, 0)).toEqual([]);
  });
});

describe('the purse', () => {
  it('spends the tree\'s money, stops at its own share, and leaves the rest', () => {
    const tree = createTreeState(15, HOUR);
    const purse = comprehensionPurse(tree);
    debitTreeState(purse, spend(5));
    expect([tree.spentUsd, hasReachedSpendCeiling(purse), hasReachedSpendCeiling(tree)]).toEqual([5, true, false]);
  });

  it('is empty when the tree is, and is the same one all the way down', () => {
    const tree = createTreeState(15, HOUR);
    const purse = comprehensionPurse(tree);
    debitTreeState(tree, spend(15));
    expect(hasReachedSpendCeiling(purse)).toBe(true);
    expect(comprehensionPurse(purse)).toBe(purse);
    expect(comprehensionPurse(tree)).toBe(purse);
  });
});
