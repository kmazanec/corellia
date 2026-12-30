import { describe, expect, it } from 'vitest';

import type { FactoryEvent } from '../../src/contract/events.js';
import { NO_VERDICT } from '../../src/contract/verdict.js';
import { sampleRun } from '../../src/dev/sample-run.js';
import { goalRuns, recordByGoalType } from '../../src/eventlog/goal-runs.js';
import { costSummary, traceStats } from '../../src/eventlog/projections.js';

const received = (goalId: string, type = 'implement', at = 1): FactoryEvent => ({
  type: 'goal-received',
  at,
  goalId,
  goal: { id: goalId, type, parentId: null, title: goalId, spec: {}, intent: 'production', scope: [], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 }, memories: [] },
});
const checked = (goalId: string, pass: boolean): FactoryEvent => ({ type: 'deterministic-checked', at: 2, goalId, verdict: { pass, findings: [] } });
const emitted = (goalId: string, blockers: string[] = []): FactoryEvent => ({
  type: 'emitted',
  at: 9,
  goalId,
  report: { artifact: null, proof: [], lessons: [], memoriesUsed: [], blockers, findings: [], learned: '' },
});
const repaired = (goalId: string): FactoryEvent => ({ type: 'repair-applied', at: 3, goalId, prescriptions: ['x'] });
const escalated = (goalId: string): FactoryEvent => ({ type: 'tier-escalated', at: 4, goalId, from: 'low', to: 'mid' });
const round = (goalId: string, n: number): FactoryEvent => ({ type: 'round-started', at: 3, goalId, round: n, spentUsd: 0, roundWallClockMs: 1 });
const asked = (goalId: string, resolution: 'park' | 'answered' | 'deny'): FactoryEvent => ({
  type: 'blocked',
  at: 5,
  goalId,
  brief: { question: 'q', options: [], links: [], deadlineMs: 1, onTimeout: 'park' },
  resolution,
});

const run = (...events: FactoryEvent[]) => goalRuns([received('g'), ...events])[0]!;

describe('goalRuns', () => {
  it('calls a run a first try only when nothing failed on the way', () => {
    expect(run(checked('g', true), emitted('g'))).toMatchObject({ state: 'done', attempts: 1, firstTry: true });
    expect(run(checked('g', false), repaired('g'), checked('g', true), emitted('g'))).toMatchObject({ state: 'done', attempts: 2, firstTry: false });
    expect(run(checked('g', false), emitted('g'))).toMatchObject({ attempts: 1, firstTry: false });
    const unjudged: FactoryEvent = { type: 'judge-verdict', at: 2, goalId: 'g', judgeType: 'critique-code', tier: 'mid', verdict: { pass: false, findings: [], failureSignature: NO_VERDICT } };
    expect(run(unjudged, emitted('g'))).toMatchObject({ state: 'done', firstTry: true });
    expect(run(asked('g', 'answered'), emitted('g'))).toMatchObject({ state: 'done', firstTry: false });
    expect(run(emitted('g', ['boom']))).toMatchObject({ state: 'failed', firstTry: false });
    expect(run(checked('g', true))).toMatchObject({ state: 'running', firstTry: false });
  });

  it('counts an attempt for each repair, tier, later round, and restart', () => {
    expect(run(repaired('g'), escalated('g'), escalated('g'))).toMatchObject({ attempts: 4, escalations: 2 });
    expect(run(round('g', 0), round('g', 1), round('g', 2))).toMatchObject({ attempts: 3, escalations: 0 });
    expect(run(asked('g', 'park'), received('g')).attempts).toBe(2);
  });

  it('gives each goal its own spend and leaves unreported spend null', () => {
    const events = sampleRun({ jobId: 'j', title: 'J', startAt: 0 });
    const runs = goalRuns(events);
    expect(runs.reduce((sum, r) => sum + r.costUsd!, 0)).toBeCloseTo(costSummary(events).tree.costUsd!, 9);
    expect(run(emitted('g')).costUsd).toBeNull();
  });
});

describe('recordByGoalType', () => {
  it('rolls runs up by type and agrees with traceStats on what both count', () => {
    const events = [
      received('a'), checked('a', true), emitted('a'),
      received('b'), checked('b', false), repaired('b'), escalated('b'), emitted('b'),
      received('c'), asked('c', 'deny'),
      received('d'), asked('d', 'park'),
      received('e'),
      received('solo', 'freeze-contract'), emitted('solo', ['boom']),
    ];
    const records = recordByGoalType(goalRuns(events));
    expect(records).toEqual([
      { goalType: 'implement', runs: 5, finished: 3, firstTry: 1, attempts: 7, escalations: 1, blocked: 2, costUsd: null },
      { goalType: 'freeze-contract', runs: 1, finished: 1, firstTry: 0, attempts: 1, escalations: 0, blocked: 1, costUsd: null },
    ]);
    const traced = traceStats(events);
    for (const r of records) expect([r.runs, r.escalations]).toEqual([traced[r.goalType]!.attempts, traced[r.goalType]!.escalations]);
  });

  it('has nothing to say about no runs', () => {
    expect(recordByGoalType([])).toEqual([]);
  });
});
