/** What a run with the coverage gate is compared on, folded from a log other runs share. */

import { expect, it } from 'vitest';

import type { FactoryEvent } from '../../src/contract/events.js';
import type { Report } from '../../src/contract/report.js';
import { projectKnowledgeRun, renderKnowledgeComparison } from '../../src/eventlog/knowledge-comparison.js';
import { makeGoal } from '../engine/stubs.js';

const received = (id: string, type: string, parentId: string | null, at: number): FactoryEvent => ({
  type: 'goal-received', at, goalId: id, goal: makeGoal({ id, type, parentId, title: `Title of ${id}` }),
});
const produced = (goalId: string, costUsd: number, at: number): FactoryEvent => ({
  type: 'produced', at, goalId, usage: { promptTokens: 1, completionTokens: 1, costUsd },
});
const emitted = (goalId: string, blockers: string[], at: number): FactoryEvent => {
  const report: Report = { artifact: null, proof: [], lessons: [], memoriesUsed: [], blockers, findings: [], learned: '' };
  return { type: 'emitted', at, goalId, report };
};

const LOG: FactoryEvent[] = [
  received('run', 'deliver-intent', null, 0),
  { type: 'gate-checked', at: 1, goalId: 'run', ok: false, missing: ['architecture', 'stack'], skipped: ['stack'] },
  received('run/map', 'map-repo', 'run', 2),
  received('run/map/part', 'summarize', 'run/map', 3),
  produced('run/map', 0.25, 4),
  produced('run/map/part', 0.5, 5),
  received('run/build', 'implement', 'run', 6),
  produced('run/build', 1, 7),
  {
    type: 'round-assessed', at: 8, goalId: 'run', round: 0, passingCount: 2, criteriaTotal: 3,
    judgeVerdict: { pass: true, findings: [] }, outcome: 'halt-max-rounds', diffDigest: [],
  },
  emitted('run', ['one criterion never passed'], 120_000),
  received('run-2', 'deliver-intent', null, 130_000),
  produced('run-2', 9, 130_001),
];

it('tells what a run spent learning from what it spent on the work', () => {
  expect(projectKnowledgeRun(LOG, 'run')).toEqual({
    spentUsd: 1.75,
    learningUsd: 0.75,
    elapsedMs: 120_000,
    learned: ['Title of run/map'],
    skipped: ['stack'],
    criteria: { passing: 2, total: 3 },
    blockers: ['one criterion never passed'],
  });
});

it('puts the runs side by side, one that never ended among them', () => {
  const table = renderKnowledgeComparison([
    { label: 'with', run: projectKnowledgeRun(LOG, 'run') },
    { label: 'without', run: projectKnowledgeRun(LOG, 'run-2') },
  ]);
  expect(table.split('\n').slice(2)).toEqual([
    '| with | $1.75 | $0.75 | 2.0 min | 2 of 3 | blocked |',
    '| without | $9.00 | $0.00 | 0.0 min | none assessed | did not end |',
    '',
    '- with learned: Title of run/map',
    '- with had no budget to learn: stack',
    '- with was blocked: one criterion never passed',
  ]);
});
