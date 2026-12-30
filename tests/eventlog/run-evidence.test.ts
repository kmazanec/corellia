/** The run-evidence projection: one tree's facts, folded from a log other trees share. */

import { describe, expect, it } from 'vitest';

import type { FactoryEvent } from '../../src/contract/events.js';
import type { Report } from '../../src/contract/report.js';
import type { Verdict } from '../../src/contract/verdict.js';
import { projectRunEvidence } from '../../src/eventlog/run-evidence.js';
import { makeGoal, textArtifact } from '../engine/stubs.js';

const usage = { promptTokens: 100, completionTokens: 20, costUsd: 0.25 };
const verdict = (pass: boolean): Verdict => ({ pass, findings: [] });

function received(id: string, type: string, parentId: string | null, at: number): FactoryEvent {
  return { type: 'goal-received', at, goalId: id, goal: makeGoal({ id, type, parentId, title: `Title of ${id}` }) };
}
function emitted(id: string, at: number, blockers: string[] = []): FactoryEvent {
  const report: Report = {
    artifact: textArtifact('x'), proof: [], lessons: [], memoriesUsed: [], blockers, findings: [], learned: '',
  };
  return { type: 'emitted', at, goalId: id, report };
}

const LOG: FactoryEvent[] = [
  received('other', 'deliver-intent', null, 0),
  { type: 'produced', at: 1, goalId: 'other', usage },
  received('root', 'deliver-intent', null, 1_000),
  { type: 'round-started', at: 1_001, goalId: 'root', round: 1, spentUsd: 0, roundWallClockMs: 1 },
  received('root/a', 'implement', 'root', 2_000),
  { type: 'produced', at: 2_100, goalId: 'root/a', usage },
  { type: 'deterministic-checked', at: 2_200, goalId: 'root/a', verdict: verdict(false) },
  { type: 'repair-applied', at: 2_300, goalId: 'root/a', prescriptions: ['fix'], usage },
  { type: 'deterministic-checked', at: 2_400, goalId: 'root/a', verdict: verdict(true) },
  { type: 'judge-verdict', at: 2_500, goalId: 'root/a', judgeType: 'critique-code', verdict: verdict(true), tier: 'mid' },
  emitted('root/a', 2_600),
  received('root/b', 'implement', 'root', 3_000),
  { type: 'tier-escalated', at: 3_100, goalId: 'root/b', from: 'mid', to: 'high' },
  emitted('root/b', 3_200, ['tests would not pass', 'second reason']),
  { type: 'pr-opened', at: 3_300, goalId: 'root/pr', treeId: 't', branch: 'b', url: 'https://github.com/acme/w/pull/7' },
  {
    type: 'round-assessed', at: 3_400, goalId: 'root', round: 1, passingCount: 2, criteriaTotal: 3,
    judgeVerdict: verdict(true), outcome: 'halt-max-rounds', diffDigest: [],
  },
  emitted('root', 61_000, ['child blocked: root/b']),
];

describe('projectRunEvidence', () => {
  it('reports what one tree did and leaves out the others', () => {
    expect(projectRunEvidence(LOG, 'root')).toEqual({
      goals: [
        { type: 'deliver-intent', count: 1, blocked: 1 },
        { type: 'implement', count: 2, blocked: 1 },
      ],
      spentUsd: 0.5,
      tokens: 240,
      elapsedMs: 60_000,
      rounds: [{ round: 1, passing: 2, total: 3, outcome: 'halt-max-rounds' }],
      verdicts: [
        { name: 'deterministic checks', passed: 1, failed: 1 },
        { name: 'critique-code', passed: 1, failed: 0 },
      ],
      repairs: 1,
      escalations: 1,
      blockers: [{ title: 'Title of root/b', type: 'implement', reason: 'tests would not pass' }],
      pullRequests: ['https://github.com/acme/w/pull/7'],
    });
  });

  it('does not call unpriced spend free', () => {
    const events: FactoryEvent[] = [
      received('root', 'deliver-intent', null, 1),
      { type: 'produced', at: 2, goalId: 'root', usage: { promptTokens: 5, completionTokens: 5 } },
    ];
    expect(projectRunEvidence(events, 'root')).toMatchObject({ spentUsd: null, tokens: 10 });
  });
});
