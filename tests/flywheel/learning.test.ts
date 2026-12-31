/**
 * The flywheel end to end: the engine, a pattern store shared by jobs of different
 * owners, and the prompts a model really receives. Only the network is stubbed.
 */

import { describe, expect, it } from 'vitest';
import { LlmBrain } from '../../src/brains/llm.js';
import type { ChildPlan, Decision } from '../../src/contract/decision.js';
import type { Goal } from '../../src/contract/goal.js';
import { Engine } from '../../src/engine/engine.js';
import { promotePatternTrust } from '../../src/engine/pattern-trust.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { patternsReadyToSign } from '../../src/flywheel/standing.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import { alwaysFailCheck, buildRegistry, leafTypeDef, makeGoal, nonLeafTypeDef, NoopMemoryView } from '../engine/stubs.js';

const SHAPE = 'deliver-intent:production:area-code:list+text';
const CAREFUL = `${SHAPE} => characterize, implement+(1)`;

const child = (localId: string, type: string, title: string, dependsOn: string[], scope: string): ChildPlan => ({
  localId, type, title, spec: { note: `${title} notes` }, dependsOn, scope: [scope], budgetShare: 0.3,
});

const acmeInvoices = {
  goal: makeGoal({
    id: 'acme-1',
    type: 'deliver-intent',
    title: 'Let Acme Bank customers download invoices',
    spec: { description: 'Invoices come from the Zurich ledger', constraints: ['Done when: a PDF opens'] },
    scope: ['src/acme-invoices/', 'tests/acme-invoices/'],
  }),
  split: [
    child('look', 'characterize', 'Read the Zurich ledger client', [], 'src/acme-invoices/'),
    child('pdf', 'implement', 'Render the Acme PDF', ['look'], 'src/acme-invoices/pdf/'),
    child('link', 'implement', 'Add the download link', ['look'], 'src/acme-invoices/link/'),
  ],
};
const ACME_WORDS = /acme|zurich|ledger|invoice|pdf|download/i;

const surveyExport = makeGoal({
  id: 'survey-1',
  type: 'deliver-intent',
  title: 'Export survey answers',
  spec: { goal: 'People can take their answers with them', acceptance: ['a CSV opens', 'it has a header'] },
  scope: ['lib/surveys'],
});

/** One factory: a shared pattern store, and an engine per job as each worker has. */
function factory(patterns = new InMemoryPatternStore()) {
  const store = new InMemoryEventStore();
  const decidePrompts: string[] = [];

  async function run(goal: Goal, answers: ChildPlan[][], options: { leavesFail?: boolean } = {}) {
    const queue = [...answers];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      const { messages } = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
      const isDecision = messages[0]!.content.includes('decision-maker');
      if (isDecision) decidePrompts.push(messages.at(-1)!.content);
      const decision: Decision = { kind: 'split', children: queue.length > 1 ? queue.shift()! : queue[0]! };
      const content = isDecision ? JSON.stringify(decision) : 'the finished work, described in enough words to count';
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), { status: 200 });
    }) as typeof fetch;

    const leaf = { deterministic: options.leavesFail === true ? [alwaysFailCheck()] : [] };
    const engine = new Engine({
      registry: buildRegistry([
        nonLeafTypeDef({ name: 'deliver-intent' }),
        leafTypeDef({ name: 'characterize', ...leaf }),
        leafTypeDef({ name: 'implement', ...leaf }),
      ]),
      brain: new LlmBrain({
        baseUrl: 'https://model.test/v1',
        apiKey: 'k',
        modelByTier: { low: 'l', mid: 'm', high: 'h' },
        fetchImpl,
      }),
      store,
      memory: new NoopMemoryView(),
      patterns,
    });
    const report = await engine.run(goal);
    return { report, prompt: decidePrompts.at(-1)! };
  }
  return { store, patterns, decidePrompts, run };
}

const plainSplit = [child('only', 'implement', 'Write the export', [], 'lib/surveys/')];

async function promptWithoutHistory(goal: Goal): Promise<string> {
  return (await factory().run(goal, [plainSplit])).prompt;
}

describe('the structure flywheel', () => {
  it('shows a differently worded job of the same shape the split that worked, and nothing else of the first job', async () => {
    const { run, patterns, store } = factory();
    expect((await run(acmeInvoices.goal, [acmeInvoices.split])).report.blockers).toEqual([]);

    const { prompt, report } = await run(surveyExport, [plainSplit]);

    expect(report.blockers).toEqual([]);
    expect(prompt).toContain('evidence, not a directive');
    expect(prompt).toContain('Trees that used it: 1 delivered, 0 failed.');
    expect(prompt).toContain('1. one characterize child\n  2. several implement children, side by side, after step 1');
    // The other owner's words reach neither this prompt nor anything the store holds.
    expect(prompt).not.toMatch(ACME_WORDS);
    expect(JSON.stringify(await patterns.list())).not.toMatch(ACME_WORDS);
    const patternEvents = [
      ...(await store.list({ type: 'pattern-consulted' })),
      ...(await store.list({ type: 'pattern-recorded' })),
    ];
    expect(JSON.stringify(patternEvents.map(({ goalId: _, ...event }) => event))).not.toMatch(ACME_WORDS);

    // The model was free to answer otherwise, and its own split is counted for itself.
    expect((await patterns.list()).map(({ shape, successes }) => [shape, successes])).toEqual([
      [CAREFUL, 1],
      [`${SHAPE} => implement`, 1],
    ]);
  });

  it('never offers a split whose tree failed', async () => {
    const { run, patterns } = factory();
    const failed = await run(acmeInvoices.goal, [acmeInvoices.split], { leavesFail: true });
    expect(failed.report.blockers).not.toEqual([]);
    expect(await patterns.list()).toMatchObject([{ shape: CAREFUL, successes: 0, failures: 1 }]);

    expect((await run(surveyExport, [plainSplit])).prompt).toBe(await promptWithoutHistory(surveyExport));
  });

  it('ignores memos under a key it does not use, signed or not', async () => {
    const patterns = InMemoryPatternStore.fromMemos([
      { shape: 'deliver-intent|acceptance,goal|answers export survey', status: 'trusted', uses: 9, successes: 9, failures: 0 },
    ]);
    const { prompt } = await factory(patterns).run(surveyExport, [plainSplit]);
    expect(prompt).toBe(await promptWithoutHistory(surveyExport));
  });

  it('holds a split to the structure a person signed, sending it back once when it departs', async () => {
    const { run, patterns, store, decidePrompts } = factory();
    for (const id of ['acme-1', 'acme-2']) await run({ ...acmeInvoices.goal, id }, [acmeInvoices.split]);
    // Repeated success brings the split to a person. It does not sign it.
    expect(patternsReadyToSign(await patterns.list())).toMatchObject([{ shape: CAREFUL, successes: 2 }]);
    expect(await store.list({ type: 'pattern-trust-signed' })).toEqual([]);
    await promotePatternTrust({
      patterns, store, now: () => 1, goalId: 'operator:cli', shape: CAREFUL, to: 'trusted', signer: 'keith', rationale: 'reviewed',
    });

    const asked = decidePrompts.length;
    // One child is enough where the signed split had several.
    const signedShape = [
      child('look', 'characterize', 'Read the survey model', [], 'lib/surveys/'),
      child('csv', 'implement', 'Write the CSV', ['look'], 'lib/surveys/'),
    ];
    const { report } = await run(surveyExport, [plainSplit, signedShape]);

    expect(report.blockers).toEqual([]);
    const [first, second, ...rest] = decidePrompts.slice(asked);
    expect(first).toContain('THE SIGNED SPLIT');
    expect(second).toContain('Your split was: implement.');
    expect(rest).toEqual([]);
    expect(decidePrompts.slice(asked).join()).not.toMatch(ACME_WORDS);
    // The whole tree, second thoughts included, is in the log, with the signed split it was offered.
    const decided = await store.list({ goalId: 'survey-1', type: 'decided' });
    expect(decided).toHaveLength(2);
    expect(await store.list({ goalId: 'survey-1', type: 'pattern-consulted' })).toMatchObject([
      { shape: SHAPE, status: 'trusted', pattern: CAREFUL },
    ]);
  });
});
