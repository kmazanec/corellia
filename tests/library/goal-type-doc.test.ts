/**
 * GOAL-TYPES.md must describe the registered types as they are, and a mismatch
 * must say what to write: whoever adds a type fixes the document from the
 * message alone.
 */

import { describe, expect, it } from 'vitest';

import type { GoalTypeDef } from '../../src/contract/goal-type.js';
import { checkGoalTypeDoc } from '../../src/library/goal-type-doc.js';

const BUILD: GoalTypeDef = {
  name: 'build-it',
  kind: 'make',
  family: 'build',
  leafOnly: true,
  tier: { default: 'mid', ladder: ['mid', 'high'] },
  deterministic: [],
  judgeType: 'judge-it',
  grants: ['fs.read', 'fs.write'],
};
const JUDGE: GoalTypeDef = { ...BUILD, name: 'judge-it', kind: 'judge', family: 'critique', tier: { default: 'high', ladder: ['high'] }, judgeType: null, grants: [] };

const BUILD_ROW = '| **`build-it`** (build) · **core** | a \\| b → diff | `fs.write`, `fs.read` (in scope) | mid → high | yes |';
const JUDGE_ROW = '| **`judge-it`** (critique) | none — judges what it is handed | high | yes |';

function doc(makeRows: string[] = [BUILD_ROW], judgeRows: string[] = [JUDGE_ROW]): string {
  return [
    '# Library',
    '| **`example`** (build) | a table outside the kinds |',
    '### make',
    '| Type (family) | Input → output | Grants | Tier | leaf_only |',
    '| --- | --- | --- | --- | --- |',
    ...makeRows,
    '### judge',
    '| Type (family) | Grants | Tier | leaf_only |',
    '| --- | --- | --- | --- |',
    ...judgeRows,
    '## Seed content',
    '| Type | Seed |',
    '| **`other`** (build) | not a library row |',
  ].join('\n');
}

describe('checkGoalTypeDoc', () => {
  it('accepts a document that agrees, whatever its prose', () => {
    expect(checkGoalTypeDoc(doc(), [BUILD, JUDGE])).toEqual([]);
  });

  it('gives the row to paste for a type with none, in the columns of its table', () => {
    const [message, ...rest] = checkGoalTypeDoc(doc([]), [BUILD, JUDGE]);
    expect(rest).toEqual([]);
    expect(message).toContain('"build-it" has no row in GOAL-TYPES.md. Add this under "### make"');
    const row = message!.split('\n')[1]!.trim();
    expect(row).toBe('| **`build-it`** (build) | <…> | `fs.read`, `fs.write` | mid → high | yes |');
    expect(checkGoalTypeDoc(doc([row]), [BUILD, JUDGE])).toEqual([]);
  });

  it.each([
    ['another ladder', { tier: { default: 'high', ladder: ['high'] } }, '"Tier", says "mid → high", but the registered type needs: high'],
    ['a grant it lacks', { grants: ['fs.read', 'fs.write', 'repo.pr'] }, 'needs: `fs.read`, `fs.write`, `repo.pr`'],
    ['no grants', { grants: [] }, 'needs: none'],
    ['another leaf rule', { leafOnly: false }, '"leaf_only", says "yes", but the registered type needs: no'],
    ['another family', { family: 'author' }, 'needs: **`build-it`** (author)'],
  ] as [string, Partial<GoalTypeDef>, string][])('gives the cell to write when the type has %s', (_name, change, expected) => {
    expect(checkGoalTypeDoc(doc(), [{ ...BUILD, ...change }, JUDGE])).toEqual([expect.stringContaining(expected)]);
  });

  it('names a row that is misplaced, repeated, or for no type', () => {
    expect(checkGoalTypeDoc(doc([]).replace(JUDGE_ROW, `${JUDGE_ROW}\n| **\`build-it\`** (build) | \`fs.read\`, \`fs.write\` | mid → high | yes |`), [BUILD, JUDGE])).toEqual([
      expect.stringContaining('move the row under "### make"'),
    ]);
    expect(checkGoalTypeDoc(doc([BUILD_ROW, BUILD_ROW]), [BUILD, JUDGE])).toEqual([expect.stringContaining('2 rows for "build-it"')]);
    expect(checkGoalTypeDoc(doc(), [BUILD])).toEqual([expect.stringContaining('"judge-it" under "### judge", but no such type is registered')]);
  });

  it('rejects a model name where a band belongs', () => {
    const row = BUILD_ROW.replace('mid → high', 'some-model');
    expect(checkGoalTypeDoc(doc([row]), [BUILD, JUDGE])).toEqual([expect.stringContaining('says "some-model"')]);
  });
});
