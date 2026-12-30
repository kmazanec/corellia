import { describe, expect, it } from 'vitest';
import type { Brain, BrainContext } from '../../src/contract/brain.js';
import type { DeclaredCaptures } from '../../src/contract/capture.js';
import type { CheckContext } from '../../src/contract/goal-type.js';
import { resolveModel, DEFAULT_CATALOG } from '../../src/brains/model-catalog.js';
import { ZERO_USAGE } from '../../src/contract/goal.js';
import { assessMilestoneRound } from '../../src/engine/milestone/round-assessment.js';
import {
  buildRegistry,
  failVerdict,
  filesArtifact,
  leafTypeDef,
  makeGoal,
  MemoryEventStore,
  passVerdict,
  ScriptedBrain,
  textArtifact,
} from './stubs.js';

function registry() {
  return buildRegistry([
    leafTypeDef({
      name: 'deliver-intent',
      leafOnly: false,
      judgeType: 'judge-integration',
      iterative: { maxRounds: 3, acceptanceJudge: 'judge-acceptance' },
    }),
    leafTypeDef({ name: 'judge-acceptance', kind: 'judge', judgeType: null }),
  ]);
}

function criteriaArtifact(anchor = 'DONE') {
  return textArtifact(JSON.stringify({
    criteria: [{
      id: 'c1',
      claim: 'the build is done',
      check: { file: 'src/x.ts', anchor },
    }],
  }));
}

describe('milestone round assessment', () => {
  it('runs criteria checks and acceptance judge', async () => {
    const store = new MemoryEventStore();

    const assessment = await assessMilestoneRound({
      goal: makeGoal({ type: 'deliver-intent', scope: ['src/'] }),
      criteriaArtifact: criteriaArtifact('DONE'),
      mergedArtifact: filesArtifact([{ path: 'src/x.ts', content: '// DONE\n' }]),
      registry: registry(),
      brain: new ScriptedBrain().queueJudge(passVerdict()),
      store,
      now: () => 1,
      checkContext: undefined,
      goldenCapture: false,
      debitUsage: () => {},
    });

    expect(assessment).toMatchObject({
      passingCount: 1,
      criteriaTotal: 1,
      judgeVerdict: { pass: true },
      diffDigest: [],
    });
    expect(assessment.checkResults).toEqual([{
      id: 'c1',
      ok: true,
      detail: 'File "src/x.ts" contains "DONE".',
    }]);
    expect(store.types()).toEqual([]);
  });

  it('holds every round to what the commission declared it needs from outside', async () => {
    const rubrics: string[] = [];
    const brain = new ScriptedBrain();
    brain.judge = async (_goal, _subject, rubric) => {
      rubrics.push(rubric);
      return { value: passVerdict(), usage: ZERO_USAGE };
    };
    const assess = (criteria: ReturnType<typeof criteriaArtifact> | null) =>
      assessMilestoneRound({
        goal: makeGoal({
          type: 'deliver-intent',
          scope: ['src/'],
          external: { facts: [{ id: 'deduction', question: 'How much?' }] },
        }),
        criteriaArtifact: criteria,
        mergedArtifact: filesArtifact([{ path: 'src/x.ts', content: '// DONE\n' }]),
        registry: registry(),
        brain,
        store: new MemoryEventStore(),
        now: () => 1,
        checkContext: undefined,
        goldenCapture: false,
        debitUsage: () => {},
      });

    expect(await assess(criteriaArtifact('DONE'))).toMatchObject({
      passingCount: 1,
      criteriaTotal: 2,
      diffDigest: ['unmet:external-fact:deduction'],
    });
    expect(rubrics[0]).toContain('[FAIL] external-fact:deduction');

    // Declared needs never stand in for the acceptance criteria.
    expect(await assess(null)).toMatchObject({ passingCount: 0, criteriaTotal: 0 });
  });

  it('shows the judge a check that was red before the tree, and lets the judge refuse the round over it', async () => {
    const red = (test: string) => ({
      ok: false, exitStatus: 1, output: `not ok 1 - ${test}`, fullOutput: `not ok 1 - ${test}`, durationMs: 1, timedOut: false,
    });
    const rubrics: string[] = [];
    const brain = new ScriptedBrain();
    brain.judge = async (_goal, _subject, rubric) => {
      rubrics.push(rubric);
      return { value: failVerdict('taxing a sale is what was asked for'), usage: ZERO_USAGE };
    };
    const criteria = [
      { id: 'built', claim: 'it is built', check: { file: 'src/x.ts' } },
      { id: 'tested', claim: 'the suite passes', check: { script: 'test' } },
    ];
    const assessment = await assessMilestoneRound({
      goal: makeGoal({ type: 'deliver-intent', scope: ['src/'] }),
      criteriaArtifact: textArtifact(JSON.stringify({ criteria })),
      mergedArtifact: filesArtifact([{ path: 'src/x.ts', content: 'x' }]),
      registry: registry(),
      brain,
      store: new MemoryEventStore(),
      now: () => 1,
      checkContext: { runScript: async () => red('taxes a sale'), runScriptAtBase: async () => red('taxes a sale') },
      goldenCapture: false,
      debitUsage: () => {},
    });

    expect(rubrics[0]).toContain('[STANDING FAILURE] tested: the suite passes');
    expect(rubrics[0]).toContain('taxes a sale');
    expect(assessment).toMatchObject({
      passingCount: 1,
      criteriaTotal: 1,
      judgeVerdict: { pass: false },
      standing: [{ criterionId: 'tested', script: 'test', failures: ['taxes a sale'] }],
    });
  });

  it('records unmet criteria in the diff digest', async () => {
    const assessment = await assessMilestoneRound({
      goal: makeGoal({ type: 'deliver-intent', scope: ['src/'] }),
      criteriaArtifact: criteriaArtifact('DONE'),
      mergedArtifact: filesArtifact([{ path: 'src/x.ts', content: '// not done\n' }]),
      registry: registry(),
      brain: new ScriptedBrain().queueJudge(passVerdict()),
      store: new MemoryEventStore(),
      now: () => 2,
      checkContext: undefined,
      goldenCapture: false,
      debitUsage: () => {},
    });

    expect(assessment.passingCount).toBe(0);
    expect(assessment.diffDigest).toEqual(['unmet:c1']);
  });

  it('appends judge-verdict and golden-candidate events when capture is enabled', async () => {
    const store = new MemoryEventStore();
    let usageDebited = false;

    await assessMilestoneRound({
      goal: makeGoal({ type: 'deliver-intent', scope: ['src/'] }),
      criteriaArtifact: criteriaArtifact('DONE'),
      mergedArtifact: filesArtifact([{ path: 'src/x.ts', content: '// DONE\n' }]),
      registry: registry(),
      brain: new ScriptedBrain().queueJudge(failVerdict('not shippable')),
      store,
      now: () => 3,
      checkContext: undefined,
      goldenCapture: true,
      brainConfig: { modelByTier: { low: 'low-model' } },
      debitUsage: () => {
        usageDebited = true;
      },
    });

    expect(usageDebited).toBe(true);
    expect(store.types()).toEqual(['judge-verdict', 'golden-candidate']);
  });

  it('sets needs.vision on the judge call when a criterion names an image-producing capture, and the need resolves only to a vision-capable model', async () => {
    let judgeCtx: BrainContext | undefined;
    const brain: Brain = {
      ...new ScriptedBrain().queueJudge(passVerdict()),
      async judge(_goal, _subject, _rubric, ctx) {
        judgeCtx = ctx;
        return { value: passVerdict(), usage: ZERO_USAGE };
      },
    } as Brain;

    const declaredCaptures: DeclaredCaptures = {
      shot: {
        kind: 'screenshot-ui',
        startScript: 'start',
        port: 3000,
        route: '/',
        outputPath: 'shot.png',
      },
    };
    const checkContext: CheckContext = { declaredCaptures };

    await assessMilestoneRound({
      goal: makeGoal({ type: 'deliver-intent', scope: ['src/'] }),
      criteriaArtifact: textArtifact(JSON.stringify({
        criteria: [{ id: 'ui', claim: 'the page renders the total', check: { capture: 'shot' } }],
      })),
      mergedArtifact: filesArtifact([{ path: 'src/x.ts', content: '// x\n' }]),
      registry: registry(),
      brain,
      store: new MemoryEventStore(),
      now: () => 5,
      checkContext,
      goldenCapture: false,
      debitUsage: () => {},
    });

    expect(judgeCtx?.needs?.vision).toBe(true);
    // The vision need resolves only to a vision-capable catalog entry: a non-vision
    // band is skipped past, never selected, for this call site.
    const resolved = resolveModel(judgeCtx!.tier, judgeCtx!.needs, DEFAULT_CATALOG);
    expect(resolved.vision).toBe(true);
  });

  it('leaves needs unset when criteria are pure script/file checks (no image judge)', async () => {
    let judgeCtx: BrainContext | undefined;
    const brain: Brain = {
      ...new ScriptedBrain().queueJudge(passVerdict()),
      async judge(_goal, _subject, _rubric, ctx) {
        judgeCtx = ctx;
        return { value: passVerdict(), usage: ZERO_USAGE };
      },
    } as Brain;

    await assessMilestoneRound({
      goal: makeGoal({ type: 'deliver-intent', scope: ['src/'] }),
      criteriaArtifact: criteriaArtifact('DONE'),
      mergedArtifact: filesArtifact([{ path: 'src/x.ts', content: '// DONE\n' }]),
      registry: registry(),
      brain,
      store: new MemoryEventStore(),
      now: () => 6,
      checkContext: undefined,
      goldenCapture: false,
      debitUsage: () => {},
    });

    expect(judgeCtx?.needs).toBeUndefined();
  });

  it('returns a failing empty judge verdict when no merged artifact exists', async () => {
    const assessment = await assessMilestoneRound({
      goal: makeGoal({ type: 'deliver-intent' }),
      criteriaArtifact: criteriaArtifact('DONE'),
      mergedArtifact: null,
      registry: registry(),
      brain: new ScriptedBrain(),
      store: new MemoryEventStore(),
      now: () => 4,
      checkContext: undefined,
      goldenCapture: false,
      debitUsage: () => {},
    });

    expect(assessment.judgeVerdict).toEqual({ pass: false, findings: [] });
  });
});
