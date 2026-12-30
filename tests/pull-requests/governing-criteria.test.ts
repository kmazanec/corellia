/** Which acceptance criteria a job was last held to, as its log has them. */

import { describe, expect, it } from 'vitest';

import type { FactoryEvent } from '../../src/contract/events.js';
import type { AcceptanceCriterion } from '../../src/library/acceptance-criteria.js';
import { criteriaOf } from '../../src/pull-requests/governing-criteria.js';

const file = (id: string, anchor: string): AcceptanceCriterion => ({ id, claim: `${id} holds`, check: { file: 'src/a.ts', anchor } });

const received = (id: string, type: string, parentId: string | null): FactoryEvent => ({
  type: 'goal-received',
  at: 1,
  goalId: id,
  goal: { id, type, parentId, title: id, spec: {}, intent: 'production', scope: [], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [] },
});
const emitted = (goalId: string, text: string | null): FactoryEvent => ({
  type: 'emitted',
  at: 2,
  goalId,
  report: { artifact: text === null ? null : { kind: 'text', text }, proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: [], learned: '' },
});
const authored = (id: string, parent: string, criteria: unknown[] | null): FactoryEvent[] => [
  received(id, 'author-acceptance-criteria', parent),
  emitted(id, criteria === null ? null : JSON.stringify({ criteria })),
];
const amended = (goalId: string, criterionId: string, to: string): FactoryEvent => ({ type: 'criterion-amended', at: 3, goalId, criterionId, from: 'x', to, evidence: 'e' });

const root = received('root', 'deliver-intent', null);

describe('criteriaOf', () => {
  it('gives the checklist the root was held to, with every moved probe where it was moved to', () => {
    const events = [root, ...authored('c', 'root', [file('one', 'keyFor'), file('two', 'limit')]), amended('root', 'one', 'bucketFor'), amended('elsewhere', 'two', 'no')];
    expect(criteriaOf(events, 'root')).toEqual([file('one', 'bucketFor'), file('two', 'limit')]);
  });

  it('gives the first checklist of the last run that had one', () => {
    const first = [root, ...authored('c', 'root', null), ...authored('d', 'root', [file('one', 'a')]), ...authored('e', 'root', [file('late', 'b')]), amended('root', 'one', 'moved')];
    expect(criteriaOf(first, 'root')).toEqual([file('one', 'moved')]);
    expect(criteriaOf([...first, root], 'root')).toEqual([file('one', 'moved')]);
    expect(criteriaOf([...first, root, ...authored('f', 'root', [file('one', 'c')])], 'root')).toEqual([file('one', 'c')]);
  });

  it('gives none for a job that never had any, or whose checklist cannot be read', () => {
    expect(criteriaOf([], 'root')).toEqual([]);
    expect(criteriaOf([root, ...authored('c', 'module', [file('one', 'a')]), emitted('root', '{"criteria":[]}')], 'root')).toEqual([]);
    expect(criteriaOf([root, received('c', 'author-acceptance-criteria', 'root'), emitted('c', 'I could not.')], 'root')).toEqual([]);
    expect(criteriaOf([root, ...authored('c', 'root', [file('one', 'a'), null, { id: 'two', claim: 'looks nice', check: 'it does' }])], 'root')).toEqual([file('one', 'a')]);
  });
});
