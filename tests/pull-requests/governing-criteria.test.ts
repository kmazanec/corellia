/** Which acceptance criteria a job was last held to, as its log has them. */

import { describe, expect, it } from 'vitest';

import type { FactoryEvent } from '../../src/contract/events.js';
import type { ReviewItem, RevisePrSpec } from '../../src/contract/pull-request.js';
import type { AcceptanceCriterion } from '../../src/library/acceptance-criteria.js';
import { criteriaOf as heldTo } from '../../src/pull-requests/governing-criteria.js';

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

const assessed = (goalId: string, round: number, ...diffDigest: string[]): FactoryEvent => ({
  type: 'round-assessed',
  at: 4,
  goalId,
  round,
  passingCount: 0,
  criteriaTotal: 2,
  judgeVerdict: { pass: false, findings: [] },
  outcome: 'halt-no-progress',
  diffDigest,
});

const criteriaOf = (events: FactoryEvent[], id: string) => heldTo(events, id).criteria;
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

describe('what a job did not meet', () => {
  const unmetOf = (...events: FactoryEvent[]) => heldTo(events, 'root').unmet;
  const held = [root, ...authored('c', 'root', [file('one', 'a'), file('two', 'b')])];

  it('is what its last assessed round found unmet, and nothing that round excused', () => {
    expect(unmetOf(...held, assessed('root', 0, 'unmet:one', 'unmet:two'), assessed('root', 1, 'unmet:two', 'standing:one'))).toEqual(['two']);
    expect(unmetOf(...held, assessed('root', 0))).toEqual([]);
    // A round may also fall short of what is no criterion, and a child has rounds of its own.
    expect(unmetOf(...held, assessed('root', 0, 'unmet:every-item-answered'), assessed('module', 0, 'unmet:one'))).toEqual([]);
  });

  it('is everything when no round was assessed against the checklist', () => {
    expect(unmetOf(...held)).toEqual(['one', 'two']);
    expect(unmetOf(...held, assessed('root', 0), root, ...authored('d', 'root', [file('three', 'c')]))).toEqual(['three']);
    expect(unmetOf(root)).toEqual([]);
  });
});

describe('criteriaOf a revision', () => {
  const carried = [file('one', 'keyFor'), file('two', 'limit')];
  const items: ReviewItem[] = [
    { id: 'comment-1', kind: 'comment', githubId: 1, on: 'conversation', by: 'ada', text: 'Quoted.' },
    { id: 'check-1', kind: 'check', name: 'test', text: 'Quoted.' },
  ];
  const spec: RevisePrSpec = {
    pullRequest: { openedBy: 'root', url: 'https://github.com/acme/widgets/pull/12', number: 12, branch: 'tree/root', base: 'main' },
    headSha: 'a'.repeat(40),
    commissioned: { title: 'root', spec: {} },
    criteria: carried,
    items,
  };
  const { goal, ...rest } = received('again', 'revise-pr', null) as Extract<FactoryEvent, { type: 'goal-received' }>;
  const revision: FactoryEvent = { ...rest, goal: { ...goal, spec } };
  const checklist = (criteria: unknown[], overruled: unknown[]): FactoryEvent[] => [
    received('c', 'author-acceptance-criteria', 'again'),
    emitted('c', JSON.stringify({ criteria, overruled })),
  ];

  it('gives what it was given when it wrote none of its own', () => {
    expect(criteriaOf([revision], 'again')).toEqual(carried);
    expect(criteriaOf([revision, received('c', 'author-acceptance-criteria', 'again'), emitted('c', 'I could not.')], 'again')).toEqual(carried);
  });

  it('leaves out what a reviewer overruled, and adds what was written for the items under ids of their own', () => {
    const events = [revision, ...checklist([file('one', 'bucketFor'), file('three', 'b')], [{ criterion: 'one', item: 'comment-1' }]), amended('again', 'three', 'c')];
    expect(criteriaOf(events, 'again')).toEqual([file('two', 'limit'), { ...file('one', 'bucketFor'), id: 'one*' }, file('three', 'c')]);
    expect(criteriaOf([revision, ...checklist([file('two', 'other')], [])], 'again').map((c) => c.id)).toEqual(['one', 'two', 'two*']);
  });

  it('keeps one that only a failing check would drop', () => {
    expect(criteriaOf([revision, ...checklist([file('three', 'b')], [{ criterion: 'one', item: 'check-1' }])], 'again').map((c) => c.id)).toEqual(['one', 'two', 'three']);
  });

  it('has met none of it until a round says so', () => {
    expect(heldTo([revision], 'again').unmet).toEqual(['one', 'two']);
    expect(heldTo([revision, assessed('again', 0, 'unmet:two')], 'again').unmet).toEqual(['two']);
    expect(heldTo([revision, assessed('again', 0), revision], 'again').unmet).toEqual(['one', 'two']);
  });

  it('starts over with each run of the job', () => {
    const lost = [revision, ...checklist([file('three', 'b')], [{ criterion: 'one', item: 'comment-1' }])];
    expect(criteriaOf([...lost, revision], 'again')).toEqual(carried);
  });
});
