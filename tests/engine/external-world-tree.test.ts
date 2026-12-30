/**
 * A commission that needs one published file and one published value, run
 * through the whole engine with the real goal types against a real repo. The
 * brain is scripted and the web is canned; everything between them is the
 * factory. The brain never sees the value except through the factory: it copies
 * whatever its context says, so a break anywhere in the chain leaves it with
 * nothing to write.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Brain, BrainContext, StepOutput } from '../../src/contract/brain.js';
import type { ChildPlan } from '../../src/contract/decision.js';
import { ZERO_USAGE, type Goal } from '../../src/contract/goal.js';
import type { Artifact } from '../../src/contract/report.js';
import { Engine } from '../../src/engine/engine.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { stubWeb } from '../helpers/stub-web.js';
import { makeGoal, MemoryEventStore, NoopMemoryView, passVerdict, textArtifact } from './stubs.js';

const FORM = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0xfe, 0x0a]);
const FORM_URL = 'https://files.example.gov/f1040.pdf';
const TAX_URL = 'https://www.example.gov/tax';
const PASSAGE = 'The standard deduction is $15,750 for single filers.';
const DEDUCTION = { id: 'deduction', question: 'What is the 2025 standard deduction for a single filer?' };
const FORM_ASSET = { url: FORM_URL, path: 'public/f1040.pdf' };

const children: ChildPlan[] = [
  {
    localId: 'criteria',
    type: 'author-acceptance-criteria',
    title: 'criteria',
    spec: { description: 'define done' },
    scope: ['src/', 'public/'],
    budgetShare: 0.3,
    dependsOn: [],
  },
  {
    localId: 'calc',
    type: 'implement',
    title: 'calculator',
    spec: { description: 'compute tax', externalFacts: [DEDUCTION], externalAssets: [FORM_ASSET] },
    scope: ['src/', 'public/'],
    budgetShare: 0.6,
    dependsOn: ['criteria'],
  },
];

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'external-world-'));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '.');
  git('commit', '-qm', 'fixture');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

/** What each goal type does, step by step; the last entry repeats. */
type Script = Record<string, (goal: Goal, ctx: BrainContext, step: number) => StepOutput>;

const emit = (artifact: Artifact): StepOutput => ({ kind: 'artifact', artifact, usage: ZERO_USAGE });
const call = (name: string, args: Record<string, unknown>): StepOutput => ({
  kind: 'tool-calls',
  calls: [{ id: `${name}-call`, name, args }],
  usage: ZERO_USAGE,
});
const criteria = textArtifact(
  JSON.stringify({ criteria: [{ id: 'has-calc', claim: 'the calculator exists', check: { file: 'src/tax.ts' } }] }),
);
const draft = (value: string, excerpt: string) =>
  textArtifact(
    JSON.stringify({
      id: 'deduction',
      claim: `The 2025 standard deduction for a single filer is ${value}.`,
      value,
      source: { url: TAX_URL, excerpt },
      confidence: 'high',
    }),
  );

/** The value the builder's context gives it, or a guess when it gives none. */
const valueInContext = (goal: Goal): string =>
  /Value: ([\d_,]+)\./.exec(goal.memories.map((m) => m.content).join('\n'))?.[1] ?? '14600';

const honest: Script = {
  'author-acceptance-criteria': () => emit(criteria),
  'ground-fact': (_goal, _ctx, step) =>
    step === 0 ? call('web_fetch', { url: TAX_URL }) : emit(draft('15750', PASSAGE)),
  implement: (goal, _ctx, step) => {
    if (step === 0) return call('fetch_resource', FORM_ASSET);
    const content = `// ${TAX_URL}\nexport const DEDUCTION = ${valueInContext(goal)};\n`;
    if (step === 1) return call('write_file', { path: 'src/tax.ts', content });
    return emit({ kind: 'files', files: [{ path: 'src/tax.ts', content }] });
  },
};

function run(script: Script) {
  const store = new MemoryEventStore();
  const steps = new Map<string, number>();
  const act = (goal: Goal, ctx: BrainContext): StepOutput => {
    const step = steps.get(goal.id) ?? 0;
    steps.set(goal.id, step + 1);
    const behaviour = script[goal.type];
    if (behaviour === undefined) throw new Error(`no script for ${goal.type}`);
    return behaviour(goal, ctx, step);
  };
  const brain: Brain = {
    decide: async (goal) => ({
      value: goal.parentId === null ? { kind: 'split', children } : { kind: 'satisfy' },
      usage: ZERO_USAGE,
    }),
    step: async (goal, _transcript, _tools, ctx) => act(goal, ctx),
    produce: async (goal, ctx) => {
      const output = act(goal, ctx);
      if (output.kind !== 'artifact') throw new Error(`${goal.type} was asked to emit`);
      return { value: output.artifact, usage: ZERO_USAGE };
    },
    judge: async () => ({ value: passVerdict(), usage: ZERO_USAGE }),
    repair: async (_goal, artifact) => ({ value: artifact, usage: ZERO_USAGE }),
  };
  const web = stubWeb({
    [FORM_URL]: { headers: { 'content-type': 'application/pdf' }, body: FORM },
    [TAX_URL]: { headers: { 'content-type': 'text/plain' }, body: `Tax year 2025.\n${PASSAGE}\n` },
  });
  const engine = new Engine({
    registry: createRegistry(starterTypes()),
    brain,
    store,
    memory: new NoopMemoryView(),
    sandbox: { repoRoot: repo, declaredScripts: {}, external: { web: web.deps } },
  });
  const root = makeGoal({
    id: 'root',
    type: 'deliver-intent',
    title: 'a tax calculator',
    spec: { description: 'a tax calculator' },
    scope: ['src/', 'public/'],
    budget: { attempts: 2, tokens: 1_000_000, toolCalls: 200, wallClockMs: 120_000 },
    maxRounds: 1,
    external: { assets: [FORM_ASSET], facts: [DEDUCTION] },
  });
  return { report: engine.run(root), store };
}

describe('a tree that needs the outside world', () => {
  it('looks the value up, vendors the file, and commits both unchanged', async () => {
    const { report, store } = run(honest);
    expect((await report).blockers).toEqual([]);

    const grounded = (await store.list({ type: 'fact-grounded' })).map((e) => (e.type === 'fact-grounded' ? e.fact : null));
    expect(grounded).toEqual([
      expect.objectContaining({ id: 'deduction', value: '15750', source: expect.objectContaining({ url: TAX_URL }) }),
    ]);

    const assessed = await store.list({ type: 'round-assessed' });
    expect(assessed.at(-1)).toMatchObject({ passingCount: 3, criteriaTotal: 3, outcome: 'done' });

    const collected = (await store.list({ type: 'worktree-collected' }))[0];
    const branch = collected?.type === 'worktree-collected' ? collected.branch : '';
    const committed = (path: string) => execFileSync('git', ['-C', repo, 'show', `${branch}:${path}`]);
    expect(committed('public/f1040.pdf').equals(FORM)).toBe(true);
    expect(committed('src/tax.ts').toString()).toContain('DEDUCTION = 15750;');

    // The file's bytes stay out of the log; its digest is what is recorded.
    const log = JSON.stringify(await store.list());
    expect(log).not.toContain('\\u0000');
    expect(log).toContain(createHash('sha256').update(FORM).digest('hex'));
  });

  it('stops the builder when the citation is invented, and records no fact', async () => {
    const { report, store } = run({
      ...honest,
      'ground-fact': (_goal, _ctx, step) =>
        step === 0 ? call('web_fetch', { url: TAX_URL }) : emit(draft('14600', 'The deduction is $14,600 for single filers.')),
    });
    expect((await report).blockers.join('\n')).toContain('the excerpt does not appear on the fetched page');
    expect(await store.list({ type: 'fact-grounded' })).toEqual([]);
    const wrote = (await store.list({ type: 'tool-call' })).some((e) => e.type === 'tool-call' && e.tool === 'write_file');
    expect(wrote).toBe(false);
  });

  it('rejects a builder that writes a recalled value over the recorded one', async () => {
    const content = 'export const DEDUCTION = 14600;\n';
    const { report, store } = run({
      ...honest,
      implement: (_goal, _ctx, step) => {
        if (step === 0) return call('fetch_resource', FORM_ASSET);
        if (step === 1) return call('write_file', { path: 'src/tax.ts', content });
        return emit({ kind: 'files', files: [{ path: 'src/tax.ts', content }] });
      },
    });
    expect((await report).blockers.join('\n')).toContain('external-fact:deduction');
    expect((await store.list({ type: 'round-assessed' })).at(-1)).toMatchObject({ passingCount: 2, criteriaTotal: 3 });
  });
});
