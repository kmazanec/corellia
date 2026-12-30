import { describe, expect, it } from 'vitest';
import type { SplitPattern } from '../../src/contract/pattern.js';
import {
  buildDecisionContext,
  memoStatus,
  shouldRunTerracedScan,
} from '../../src/engine/decision/context.js';
import { makeGoal, nonLeafTypeDef } from './stubs.js';

const pattern: SplitPattern = {
  shape: 'splitter:production:whole-repo:empty => leaf',
  goalShape: 'splitter:production:whole-repo:empty',
  steps: [{ type: 'leaf', many: false, after: [] }],
  status: 'provisional',
  uses: 1,
  successes: 1,
  failures: 0,
};

describe('decision context', () => {
  it('derives memo status from an absent and a present pattern', () => {
    expect(memoStatus(null)).toBe('none');
    expect(memoStatus(pattern)).toBe('provisional');
    expect(memoStatus({ ...pattern, status: 'trusted' })).toBe('trusted');
  });

  it('builds the brain context from goal, type policy, and hints', () => {
    expect(buildDecisionContext({
      goal: makeGoal({
        memories: [{
          id: 'm1',
          layer: 'project',
          content: 'topic',
          provenance: 'trusted',
        }],
      }),
      typeDef: nonLeafTypeDef({ mustDecompose: true }),
      tier: 'mid',
      pattern,
      skill: 'skill block',
      repoShape: 'repo shape',
    })).toMatchObject({
      tier: 'mid',
      memories: [{ id: 'm1' }],
      skill: 'skill block',
      repoShape: 'repo shape',
      mustDecompose: true,
      patternHint: pattern,
    });
  });

  it('has no hint for a shape without a pattern', () => {
    const ctx = buildDecisionContext({
      goal: makeGoal(),
      typeDef: nonLeafTypeDef(),
      tier: 'low',
      pattern: null,
      skill: undefined,
      repoShape: undefined,
    });

    expect('patternHint' in ctx).toBe(false);
  });

  it('runs terraced scan only for novel shapes with judge support', () => {
    expect(shouldRunTerracedScan({
      scan: { k: 2, lenses: ['a'] },
      memoStatus: 'none',
      hasJudgeSplit: true,
    })).toBe(true);
    expect(shouldRunTerracedScan({
      scan: { k: 1, lenses: ['a'] },
      memoStatus: 'none',
      hasJudgeSplit: true,
    })).toBe(false);
    expect(shouldRunTerracedScan({
      scan: { k: 2, lenses: ['a'] },
      memoStatus: 'provisional',
      hasJudgeSplit: true,
    })).toBe(false);
  });
});
