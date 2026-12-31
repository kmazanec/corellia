import { describe, expect, it, vi } from 'vitest';
import { judgeLeafArtifact } from '../../src/engine/leaf-judge.js';
import {
  buildRegistry,
  failVerdict,
  leafTypeDef,
  makeGoal,
  passVerdict,
  ScriptedBrain,
  textArtifact,
  MemoryEventStore,
} from './stubs.js';

describe('leaf judge', () => {
  it('judges the artifact and appends a judge verdict event', async () => {
    const store = new MemoryEventStore();
    const typeDef = leafTypeDef({ name: 'impl', judgeType: 'judge-impl' });
    const brain = new ScriptedBrain().queueJudge(passVerdict());

    const result = await judgeLeafArtifact({
      goal: makeGoal({ type: 'impl' }),
      artifact: textArtifact('done'),
      typeDef,
      judgeType: 'judge-impl',
      tier: 'low',
      registry: buildRegistry([
        typeDef,
        leafTypeDef({ name: 'judge-impl', family: 'judge' }),
      ]),
      brain,
      store,
      now: () => 1,
      goldenCapture: false,
    });

    expect(result.verdict.pass).toBe(true);
    expect((await store.list()).map((event) => event.type)).toEqual(['judge-verdict']);
  });

  it('captures golden candidates when enabled', async () => {
    const store = new MemoryEventStore();
    const typeDef = leafTypeDef({ name: 'impl', judgeType: 'judge-impl' });
    const brain = new ScriptedBrain().queueJudge(passVerdict());

    await judgeLeafArtifact({
      goal: makeGoal({ type: 'impl' }),
      artifact: textArtifact('done'),
      typeDef,
      judgeType: 'judge-impl',
      tier: 'low',
      registry: buildRegistry([
        typeDef,
        leafTypeDef({ name: 'judge-impl', family: 'judge' }),
      ]),
      brain,
      store,
      now: () => 2,
      goldenCapture: true,
      brainConfig: { modelByTier: { low: 'test-model' } },
    });

    expect((await store.list()).map((event) => event.type)).toEqual([
      'judge-verdict',
      'golden-candidate',
    ]);
    const golden = (await store.list({ type: 'golden-candidate' }))[0];
    expect(golden).toMatchObject({ type: 'golden-candidate', model: 'test-model' });
  });

  it('returns failing verdicts to the attempt loop', async () => {
    const store = new MemoryEventStore();
    const typeDef = leafTypeDef({ name: 'impl', judgeType: 'judge-impl' });
    const brain = new ScriptedBrain().queueJudge(failVerdict('not enough'));

    const result = await judgeLeafArtifact({
      goal: makeGoal({ type: 'impl' }),
      artifact: textArtifact('partial'),
      typeDef,
      judgeType: 'judge-impl',
      tier: 'low',
      registry: buildRegistry([
        typeDef,
        leafTypeDef({ name: 'judge-impl', family: 'judge' }),
      ]),
      brain,
      store,
      now: () => 3,
      goldenCapture: false,
    });

    expect(result.verdict).toMatchObject({
      pass: false,
      findings: [{ title: 'not enough' }],
    });
  });

  it("tells the judge which of the author's own checks last failed, and says nothing when none did", async () => {
    const typeDef = leafTypeDef({ name: 'impl', judgeType: 'judge-impl' });
    const registry = buildRegistry([typeDef, leafTypeDef({ name: 'judge-impl', family: 'judge' })]);
    const rubricAfter = async (...runs: [goalId: string, command: string, exitStatus: number | null][]): Promise<string> => {
      const store = new MemoryEventStore();
      for (const [goalId, command, exitStatus] of runs) {
        await store.append({ type: 'script-ran', at: 1, goalId, command, exitStatus, durationMs: 1, outputRef: 'x' });
      }
      const brain = new ScriptedBrain().queueJudge(passVerdict());
      const judged = vi.spyOn(brain, 'judge');
      const goal = makeGoal({ id: 'root/impl', type: 'impl' });
      await judgeLeafArtifact({ goal, artifact: textArtifact('done'), typeDef, judgeType: 'judge-impl', tier: 'low', registry, brain, store, now: () => 1, goldenCapture: false });
      return judged.mock.calls[0]![2];
    };

    const clean = await rubricAfter();
    expect(await rubricAfter(['root/impl', 'test a', 1], ['root/impl', 'test a', 0], ['root/other', 'test b', 1])).toBe(clean);

    const rubric = await rubricAfter(['root/impl', 'test a', 0], ['root/impl', 'test a', 1], ['root/impl', 'build', null]);
    expect(rubric.startsWith(clean)).toBe(true);
    expect(rubric).toContain('- `test a` (exit 1)\n- `build` (did not finish)');
  });
});
