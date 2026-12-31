import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ScriptResult } from '../../src/contract/tool.js';
import type { Verdict } from '../../src/contract/verdict.js';
import { Engine } from '../../src/engine/engine.js';
import { assessMilestoneRound } from '../../src/engine/milestone/round-assessment.js';
import { sanitizeTreeId } from '../../src/engine/worktree.js';
import type { AcceptanceCriterion } from '../../src/library/acceptance-criteria.js';
import { anchorsGrounded } from '../../src/library/anchor-grounding.js';
import {
  buildRegistry,
  failVerdict,
  filesArtifact,
  leafTypeDef,
  makeGoal,
  MemoryEventStore,
  NoopMemoryView,
  passVerdict,
  ScriptedBrain,
  textArtifact,
} from './stubs.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', encoding: 'utf-8' }).trim();
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

const registry = buildRegistry([
  leafTypeDef({
    name: 'deliver-intent',
    leafOnly: false,
    judgeType: null,
    iterative: { maxRounds: 3, acceptanceJudge: 'judge-acceptance' },
  }),
  leafTypeDef({ name: 'judge-acceptance', kind: 'judge', judgeType: null }),
]);

/** The view exists under another name than the author guessed, and a test drives it. */
const DELIVERED = {
  'src/live-view.ts': 'export function tailStore(store: Store) {}\nexport const REFRESH_MS = 250;\n',
  'tests/live-view.test.ts': "import { tailStore } from '../src/live-view.js';\nit('streams', () => {\n  tailStore(fake);\n});\n",
};
const TESTS_PASS: AcceptanceCriterion = { id: 'suite', claim: 'the suite is green', check: { script: 'test' } };
const GUESS: AcceptanceCriterion = {
  id: 'both-stores',
  claim: 'the live view works against every store',
  check: { file: 'src/live-view.ts', anchor: 'EventSource' },
};

/** One milestone run: a base commit, delivered files, and a way to assess rounds. */
function milestone(options: {
  base?: Record<string, string>;
  delivered?: Record<string, string>;
  criteria?: AcceptanceCriterion[];
  commission?: string;
  scriptOk?: boolean;
}) {
  const root = mkdtempSync(join(tmpdir(), 'corellia-amend-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  git(root, 'init');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test User');
  write(root, options.base ?? { 'README.md': '# app\n' });
  git(root, 'add', '--all');
  git(root, 'commit', '-m', 'init');
  const baseSha = git(root, 'rev-parse', 'HEAD');
  write(root, options.delivered ?? DELIVERED);

  const store = new MemoryEventStore();
  const moved = new Map<string, string>();
  const rubrics: string[] = [];
  return {
    root,
    store,
    rubrics,
    assess: async (verdict: Verdict = passVerdict()) => {
      const brain = new ScriptedBrain().queueJudge(verdict);
      const judge = brain.judge.bind(brain);
      brain.judge = (goal, subject, rubric, ctx) => {
        rubrics.push(rubric);
        return judge(goal, subject, rubric, ctx);
      };
      return assessMilestoneRound({
        goal: makeGoal({
          type: 'deliver-intent',
          title: 'Watch a run live',
          spec: { description: options.commission ?? 'An operator can watch a run as it happens.' },
          scope: ['src/', 'tests/'],
        }),
        criteriaArtifact: textArtifact(JSON.stringify({ criteria: options.criteria ?? [TESTS_PASS, GUESS] })),
        mergedArtifact: filesArtifact([{ path: 'src/live-view.ts', content: 'x' }]),
        registry,
        brain,
        store,
        now: () => 1,
        checkContext: {
          sandboxRoot: root,
          runScript: async (): Promise<ScriptResult> => ({
            ok: options.scriptOk ?? true,
            exitStatus: options.scriptOk === false ? 1 : 0,
            output: '',
            fullOutput: '',
            durationMs: 1,
            timedOut: false,
          }),
        },
        goldenCapture: false,
        amendable: { worktree: { root, baseSha }, moved },
        debitUsage: () => {},
      });
    },
  };
}

describe('criterion anchor amendment', () => {
  it('moves a guessed anchor to the tested export that replaced it, with the evidence in the event', async () => {
    const run = milestone({});
    const assessment = await run.assess();

    expect(assessment.passingCount).toBe(2);
    expect(assessment.criteria[1]).toEqual({ ...GUESS, check: { file: 'src/live-view.ts', anchor: 'tailStore' } });
    expect(await run.store.list({ type: 'criterion-amended' })).toEqual([
      {
        type: 'criterion-amended',
        at: 1,
        goalId: expect.any(String),
        criterionId: 'both-stores',
        from: 'EventSource',
        to: 'tailStore',
        evidence:
          'src/live-view.ts:1 exports "tailStore", new in this tree; tests/live-view.test.ts:3 uses it; script "test" passed',
      },
    ]);
    expect(run.rubrics[0]).toContain('[PROPOSED] both-stores: the live view works against every store');
  });

  it('moves an anchor in a test file to the new export that test exercises', async () => {
    const covered: AcceptanceCriterion = {
      id: 'new-behavior-tested',
      claim: 'live tailing is covered by tests',
      check: { file: 'tests/live-view.test.ts', anchor: 'follow' },
    };
    const assessment = await milestone({ criteria: [TESTS_PASS, covered] }).assess();
    expect(assessment.criteria[1]!.check).toEqual({ file: 'tests/live-view.test.ts', anchor: 'tailStore' });
  });

  it('changes nothing when the acceptance judge refuses the round', async () => {
    const run = milestone({});
    const assessment = await run.assess(failVerdict('the Postgres store is not supported'));
    expect(assessment.diffDigest).toEqual(['unmet:both-stores']);
    expect(run.store.types()).toEqual([]);
  });

  it('keeps an accepted amendment for later rounds, and never moves the same criterion twice', async () => {
    const run = milestone({});
    await run.assess();
    expect((await run.assess()).passingCount).toBe(2);

    write(run.root, {
      'src/live-view.ts': 'export function watchStore(store: Store) {}\n',
      'tests/live-view.test.ts': "it('streams', () => { watchStore(fake); });\n",
    });
    expect((await run.assess()).diffDigest).toEqual(['unmet:both-stores']);
    expect(run.store.types()).toEqual(['criterion-amended']);
  });

  const named = (claim: string): AcceptanceCriterion[] => [TESTS_PASS, { ...GUESS, claim }];
  it.each<[string, Parameters<typeof milestone>[0]]>([
    ['the commission states the name', { commission: 'Expose EventSource so other tools can subscribe to a store.' }],
    ['the claim states the name', { criteria: named('EventSource serves every store') }],
    ['the file had the name at the base', { base: { 'src/live-view.ts': 'export class EventSource {}\n' } }],
    ['the tree built the name in another file', {
      delivered: { ...DELIVERED, 'src/source.ts': 'export class EventSource {}\n' },
    }],
    ['a script criterion fails', { scriptOk: false }],
    ['no test script is among the criteria', { criteria: [{ ...TESTS_PASS, check: { script: 'lint' } }, GUESS] }],
    ['no test uses the new export', {
      delivered: { ...DELIVERED, 'tests/live-view.test.ts': "// tailStore\nit('streams', () => {});\n" },
    }],
    ['the only test using it is skipped', {
      delivered: { ...DELIVERED, 'tests/live-view.test.ts': "it.skip('streams', () => { tailStore(fake); });\n" },
    }],
    ['the new export was there at the base', { base: { 'src/live-view.ts': 'export function tailStore() {}\n' } }],
    ['the new export is about something else', { criteria: named('operators see progress on screen') }],
    ['two new exports fit equally well', {
      delivered: {
        'src/live-view.ts': 'export function tailStore() {}\nexport function openStore() {}\n',
        'tests/live-view.test.ts': "it('streams', () => { tailStore(openStore()); });\n",
      },
    }],
    ['the anchor is output text, not a code name', {
      criteria: [TESTS_PASS, { ...GUESS, check: { file: 'src/live-view.ts', anchor: '--follow' } }],
    }],
    ['the file does not exist', {
      criteria: [TESTS_PASS, { ...GUESS, check: { file: 'src/other.ts', anchor: 'EventSource' } }],
    }],
  ])('leaves the criterion unmet when %s', async (_reason, options) => {
    const run = milestone(options);
    const assessment = await run.assess();
    expect(assessment.diffDigest).toContain('unmet:both-stores');
    expect(run.store.types()).toEqual([]);
  });
});

it('a sandboxed run converges on a guessed anchor, and the collect commit says the check moved', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'corellia-amend-run-'));
  cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test User');
  // The repo knows the name, so the author-time guard lets the anchor through.
  write(repo, { 'src/events.ts': 'export interface EventSource {}\n', 'suite.mjs': 'process.exit(0);\n' });
  git(repo, 'add', '--all');
  git(repo, 'commit', '-m', 'init');

  const brain = new ScriptedBrain()
    .queueDecide({
      kind: 'split',
      children: [
        { localId: 'crit', type: 'author-acceptance-criteria', title: 'mint', spec: {}, dependsOn: [], scope: [], budgetShare: 0.3 },
        { localId: 'b', type: 'build', title: 'build', spec: {}, dependsOn: ['crit'], scope: [], budgetShare: 0.5 },
      ],
    })
    .queueProduce(textArtifact(JSON.stringify({ criteria: [TESTS_PASS, GUESS] })))
    .queueProduce(filesArtifact(Object.entries(DELIVERED).map(([path, content]) => ({ path, content }))))
    .queueJudge(passVerdict())
    .queueJudge(passVerdict());
  const produce = brain.produce.bind(brain);
  brain.produce = async (goal, ctx) => {
    if (goal.type === 'build') write(join(repo, '.corellia', 'worktrees', sanitizeTreeId('live')), DELIVERED);
    return produce(goal, ctx);
  };

  const store = new MemoryEventStore();
  const engine = new Engine({
    registry: buildRegistry([
      leafTypeDef({ name: 'deliver-intent', leafOnly: false, judgeType: 'judge-integration', iterative: { maxRounds: 1, acceptanceJudge: 'judge-acceptance' } }),
      leafTypeDef({ name: 'author-acceptance-criteria', judgeType: null, deterministic: [anchorsGrounded] }),
      leafTypeDef({ name: 'build', judgeType: null }),
      leafTypeDef({ name: 'judge-integration', kind: 'judge', judgeType: null }),
      leafTypeDef({ name: 'judge-acceptance', kind: 'judge', judgeType: null }),
    ]),
    brain,
    store,
    memory: new NoopMemoryView(),
    sandbox: { repoRoot: repo, declaredScripts: { test: 'suite.mjs' } },
  });
  const report = await engine.run(
    makeGoal({ id: 'live', type: 'deliver-intent', title: 'Watch a run live', scope: ['src/', 'tests/', 'docs/'] }),
  );

  expect(report.blockers).toEqual([]);
  expect(await store.list({ type: 'round-assessed' })).toMatchObject([{ passingCount: 2, outcome: 'done' }]);
  expect(await store.list({ type: 'criterion-amended' })).toMatchObject([{ from: 'EventSource', to: 'tailStore' }]);
  expect(await store.list({ type: 'review-manifest' })).toMatchObject([{ manifest: { tests: { casesAdded: 1 } } }]);
  const branch = git(repo, 'branch', '--list', 'tree/*', '--format=%(refname:short)');
  expect(git(repo, 'log', '--format=%B', branch)).toContain('both-stores: "EventSource" → "tailStore"');
});
