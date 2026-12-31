/**
 * Replay re-runs today's engine over a recorded run. Runs here are recorded by the
 * production engine with a scripted brain; the replay sees only the log.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { childrenDelivered, recordedRuns, type RecordedRun } from '../../src/replay/recorded-run.js';
import { replayRun, type ReplayResult } from '../../src/replay/replay-run.js';
import { createRegistry } from '../../src/library/registry.js';
import { patternKey, splitSteps } from '../../src/flywheel/pattern-key.js';
import { specShape } from '../../src/flywheel/shape.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import { StepTransportError, type Brain, type StepOutput } from '../../src/contract/brain.js';
import { ZERO_USAGE } from '../../src/contract/goal.js';
import type { FactoryEvent } from '../../src/contract/events.js';
import type { GoalTypeDef } from '../../src/contract/goal-type.js';
import type { Verdict } from '../../src/contract/verdict.js';
import { ROOT, SPLIT, child, library, record } from './recorded-scenario.js';
import { leafTypeDef, makeGoal, passVerdict, textArtifact } from '../engine/stubs.js';

/** An engine rule a test can change: whether a prescribed failure is repaired before it escalates. */
const rule = vi.hoisted(() => ({ repairsFirst: true }));

vi.mock('../../src/engine/attempt/failure.js', async (original) => {
  const actual = await original<typeof import('../../src/engine/attempt/failure.js')>();
  const unprescribed = (verdict: Verdict): Verdict => ({
    ...verdict,
    findings: verdict.findings.map(({ prescription: _, ...finding }) => finding),
  });
  return {
    ...actual,
    resolveAttemptFailure: (params: Parameters<typeof actual.resolveAttemptFailure>[0]) =>
      actual.resolveAttemptFailure(
        rule.repairsFirst ? params : { ...params, verdict: unprescribed(params.verdict) },
      ),
  };
});

afterEach(() => {
  rule.repairsFirst = true;
});

function onlyRun(events: readonly FactoryEvent[]): RecordedRun {
  const runs = recordedRuns(events);
  expect(runs).toHaveLength(1);
  return runs[0]!;
}

function replay(events: readonly FactoryEvent[], types: GoalTypeDef[] = library()): Promise<ReplayResult> {
  return replayRun(onlyRun(events), createRegistry(types));
}

/** The recorded event a replay stopped at, by type and goal. */
function stoppedAt({ outcome }: ReplayResult) {
  if (outcome.kind === 'reproduced') return undefined;
  return { goalId: outcome.goalId, type: outcome.expected?.event.type };
}

describe('an unchanged engine', () => {
  it('reproduces every control-flow event of the run it recorded', async () => {
    const log = await record();
    const result = await replay(log);

    expect(result.outcome).toEqual({ kind: 'reproduced' });
    expect(result.reproduced).toBe(result.run.events.length);
    expect(result.assumptions).toEqual([]);
    const types = new Set(result.run.events.map(({ event }) => event.type));
    for (const turn of ['judge-verdict', 'repair-applied', 'tier-escalated', 'tool-call', 'emitted'] as const) {
      expect(types).toContain(turn);
    }
  });

  it('reproduces a run whose split was held to a signed one', async () => {
    const patterns = new InMemoryPatternStore();
    const signed = patternKey(specShape(ROOT), splitSteps(SPLIT));
    await patterns.record(signed, 'success');
    await patterns.promote(signed, 'trusted');
    const log = await record({ engine: { patterns } });
    expect(log).toContainEqual(expect.objectContaining({ type: 'pattern-consulted', status: 'trusted', pattern: signed }));

    expect((await replay(log)).outcome).toEqual({ kind: 'reproduced' });
  });

  it('takes no notice of the diff a sandboxed run leaves', async () => {
    const log = await record();
    const file = { path: 'src/a.ts', status: 'added' as const, additions: 1, deletions: 0, inScope: true, patch: '@@ -0,0 +1 @@\n+a' };
    const result = await replay([...log, { type: 'diff-recorded', at: 9, goalId: ROOT.id, treeId: ROOT.id, diff: { files: [file], total: 1 } }]);

    expect(result.outcome).toEqual({ kind: 'reproduced' });
  });

  it('reproduces a log that stops partway, up to where it stops', async () => {
    const log = await record();
    const cut = log.slice(0, log.findIndex((e) => e.type === 'repair-applied') + 1);
    const result = await replay(cut);

    expect(result.run.complete).toBe(false);
    expect(result.outcome).toEqual({ kind: 'reproduced' });
    expect(result.reproduced).toBe(result.run.events.length);
  });

  it('reproduces a halt at the spend ceiling, though part of the spend left no event', async () => {
    const root = { ...ROOT, spendCeilingUsd: 0.05 };
    const log = await record({
      root,
      script: {
        decide: {
          [ROOT.title]: [
            { value: { kind: 'split', children: [child('a', 'no-such-type')] }, usage: { promptTokens: 1, completionTokens: 1, costUsd: 0.04 } },
            { value: { kind: 'split', children: SPLIT }, usage: { promptTokens: 1, completionTokens: 1, costUsd: 0.02 } },
          ],
        },
      },
    });
    expect(log.map((e) => e.type)).toContain('ceiling-reached');

    expect((await replay(log)).outcome).toEqual({ kind: 'reproduced' });
  });

  it('reproduces step calls that failed, which the log shows only by what came next', async () => {
    const outputs: (StepOutput | Error)[] = [
      new StepTransportError('timeout'),
      new StepTransportError('timeout'),
      { kind: 'artifact', artifact: textArtifact('done'), usage: ZERO_USAGE },
    ];
    const step: Brain['step'] = async () => {
      const output = outputs.shift();
      if (output === undefined) throw new Error('script exhausted');
      if (output instanceof Error) throw output;
      return output;
    };
    const types = [leafTypeDef({ name: 'build', grants: ['fs.read'] })];
    const log = await record({
      root: makeGoal({ id: 'leaf', type: 'build' }),
      types,
      engine: { brain: { step } as Brain },
    });
    expect(log.map((e) => e.type)).toEqual(expect.arrayContaining(['malformation-reprompt', 'tier-escalated', 'step']));

    expect((await replay(log, types)).outcome).toEqual({ kind: 'reproduced' });
  });

  it('reproduces a memory report that was refused, of which the log keeps no arguments', async () => {
    const report = (id: string, used: string[]): StepOutput => ({ kind: 'tool-calls', calls: [{ id, name: 'report_memory', args: { used } }], usage: ZERO_USAGE });
    const outputs: StepOutput[] = [report('c1', ['M7']), report('c2', []), { kind: 'artifact', artifact: textArtifact('done'), usage: ZERO_USAGE }];
    const types = [leafTypeDef({ name: 'build', grants: ['fs.read'] })];
    const step: Brain['step'] = async () => outputs.shift()!;
    const log = await record({ root: makeGoal({ id: 'leaf', type: 'build' }), types, engine: { brain: { step } as Brain } });
    expect(log.flatMap((e) => (e.type === 'tool-call' ? [e.outcome] : []))).toEqual(['refused', 'ran']);

    expect((await replay(log, types)).outcome).toEqual({ kind: 'reproduced' });
  });
});

describe('a changed engine', () => {
  it('is reported at the first event its verdict routing changes', async () => {
    const log = await record();
    rule.repairsFirst = false;
    const result = await replay(log);

    expect(result.outcome).toMatchObject({
      kind: 'diverged',
      goalId: 'root/parser',
      expected: { event: { type: 'repair-applied' } },
      actual: 'tier-escalated from=low to=mid',
    });
    const position = result.outcome.kind === 'diverged' ? result.outcome.expected?.position : undefined;
    expect(log[position! - 1]?.type).toBe('repair-applied');
  });

  it('is reported when a grant the run relied on is withdrawn', async () => {
    const log = await record();
    const result = await replay(log, library({ build: { grants: ['fs.read'] } }));

    expect(result.outcome).toMatchObject({
      kind: 'diverged',
      goalId: 'root/parser',
      actual: 'tool-call tool=write_file outcome=refused',
    });
  });

  it('is reported when it goes on past the recorded end of a goal', async () => {
    const log = await record({
      root: makeGoal({ id: 'leaf', type: 'document' }),
      types: [leafTypeDef({ name: 'document' })],
      script: { produce: { document: [textArtifact('done')] } },
    });
    const run = onlyRun(log);
    const ended = { ...run, events: run.events.filter(({ event }) => event.type !== 'emitted') };
    const result = await replayRun(ended, createRegistry([leafTypeDef({ name: 'document' })]));

    expect(result.outcome).toEqual({ kind: 'diverged', goalId: 'leaf', expected: null, actual: 'emitted blockers=0' });
  });

  it('is reported when it can no longer produce the recorded order', async () => {
    const independent = [child('a', 'note'), child('b', 'note')];
    const types = [...library(), leafTypeDef({ name: 'note' })];
    const log = await record({
      types,
      script: {
        decide: { [ROOT.title]: [{ kind: 'split', children: independent }] },
        produce: { note: [textArtifact('done')] },
        judge: { [ROOT.title]: [passVerdict()] },
      },
    });
    const received = log.findIndex((e) => e.type === 'goal-received' && e.goalId === 'root/b');
    expect(received).toBeLessThan(log.findIndex((e) => e.type === 'emitted' && e.goalId === 'root/a'));

    // The siblings ran side by side; an engine that makes b wait for a cannot follow.
    const result = await replay(log.map((e) => withDependency(e, 'b', 'a')), types);
    expect(result.outcome).toMatchObject({
      kind: 'diverged',
      goalId: 'root/b',
      expected: { event: { type: 'goal-received' } },
      actual: expect.stringContaining('the goal does not get this far'),
    });
  });
});

describe('an input the log does not hold', () => {
  it('stops the replay rather than being blamed on the engine', async () => {
    const log = await record();
    const older = log.map((e) => {
      if (e.type !== 'judge-verdict') return e;
      const { proposal: _, ...withoutProposal } = e;
      return withoutProposal;
    });
    const result = await replay(older);

    expect(result.outcome).toMatchObject({
      kind: 'unrecorded',
      missing: 'the split proposal that failed its structural check',
    });
    expect(stoppedAt(result)).toEqual({ goalId: 'root', type: 'judge-verdict' });
  });

  it('is the integrated artifact when no child of that round reported one, whatever an earlier round did', () => {
    const round = (n: number): FactoryEvent => ({ type: 'round-started', at: n, goalId: 'root', round: n, spentUsd: 0, roundWallClockMs: 1 });
    const emitted = (delivered: boolean): FactoryEvent => ({
      type: 'emitted',
      at: 1,
      goalId: 'root/build',
      report: { artifact: delivered ? textArtifact('x') : null, proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: [], learned: '' },
    });
    const verdict = (): FactoryEvent => ({ type: 'judge-verdict', at: 2, goalId: 'root', judgeType: 'judge-integration', verdict: passVerdict(), tier: 'mid' });
    const [first, second] = [verdict(), verdict()];
    const events = [round(0), emitted(true), first, round(1), emitted(false), second].map((event, i) => ({ position: i + 1, event }));
    const run: RecordedRun = { root: makeGoal({ id: 'root' }), events, complete: true, goldenCapture: true };

    expect(childrenDelivered(run, 'root', first)).toBe(true);
    expect(childrenDelivered(run, 'root', second)).toBe(false);
  });
});

function withDependency(event: FactoryEvent, localId: string, on: string): FactoryEvent {
  if (event.type === 'child-spawned' && event.childId === `root/${localId}`) {
    return { ...event, dependsOn: [`root/${on}`] };
  }
  if (event.type === 'decided' && event.decision.kind === 'split') {
    const children = event.decision.children.map((c) => (c.localId === localId ? { ...c, dependsOn: [on] } : c));
    return { ...event, decision: { ...event.decision, children } };
  }
  return event;
}
