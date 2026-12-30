import { describe, expect, it } from 'vitest';
import { LlmBrain } from '../../src/brains/llm.js';
import type { BrainContext } from '../../src/contract/brain.js';
import type { Goal } from '../../src/contract/goal.js';
import type { SplitPattern } from '../../src/contract/pattern.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';

const goal: Goal = {
  id: 'g1',
  type: 'deliver-intent',
  parentId: null,
  title: 'Export survey answers',
  spec: { description: 'as a CSV' },
  intent: 'production',
  scope: ['src/surveys/'],
  budget: { attempts: 3, tokens: 1000, toolCalls: 10, wallClockMs: 60_000 },
  memories: [],
};
const plain: BrainContext = { tier: 'mid', memories: [] };

const pattern: SplitPattern = {
  shape: 'deliver-intent:production:area-code:text => characterize, freeze-contract, implement+(1&2)',
  goalShape: 'deliver-intent:production:area-code:text',
  steps: [
    { type: 'characterize', many: false, after: [] },
    { type: 'freeze-contract', many: false, after: [] },
    { type: 'implement', many: true, after: [0, 1] },
  ],
  status: 'provisional',
  uses: 5,
  successes: 4,
  failures: 1,
};

/** The user prompt a call sends, with only the network stubbed. */
async function promptOf(call: 'decide' | 'produce', ctx: BrainContext): Promise<string> {
  let prompt = '';
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    prompt = (JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages.at(-1)!.content;
    const content = call === 'decide' ? '{"kind":"satisfy"}' : 'the finished work, described in enough words to count';
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), { status: 200 });
  }) as typeof fetch;
  const brain = new LlmBrain({
    baseUrl: 'https://model.test/v1', apiKey: 'k', modelByTier: { low: 'l', mid: 'm', high: 'h' }, fetchImpl,
  });
  await brain[call](goal, ctx);
  return prompt;
}

/** What a context adds to the prompt; fails unless the rest is untouched. */
async function added(call: 'decide' | 'produce', ctx: Partial<BrainContext>): Promise<string> {
  const [before, after] = [await promptOf(call, plain), await promptOf(call, { ...plain, ...ctx })];
  const at = [...before].findIndex((char, i) => char !== after[i]);
  const section = after.slice(at, at + after.length - before.length);
  expect(after.slice(0, at) + after.slice(at + section.length)).toBe(before);
  return section;
}

describe('a pattern in the decide prompt', () => {
  it('is offered as evidence with its record, for the brain to use, change or set aside', async () => {
    const section = await added('decide', { patternHint: pattern });
    expect(section).toContain('evidence, not a directive');
    expect(section).toContain('4 delivered, 1 failed');
    expect(section).toContain(
      '  1. one characterize child\n' +
        '  2. one freeze-contract child\n' +
        '  3. several implement children, side by side, after steps 1 and 2\n',
    );
    expect(section).toContain('change it or set it aside where it does not');
    expect(section).toContain('write every title, spec and scope from the goal above');
  });

  it('is the structure to follow once a person has signed it', async () => {
    const section = await added('decide', { patternHint: { ...pattern, status: 'trusted' } });
    expect(section).toContain('A person has approved this structure');
    expect(section).toContain('use these steps, with these types and in this order');
    expect(section).not.toContain('evidence, not a directive');
  });
});

describe('a scan lens in the prompt', () => {
  const declared = createRegistry(starterTypes());
  const lenses = [...new Set(declared.names().flatMap((name) => declared.get(name).scan?.lenses ?? []))];

  it.each(['decide', 'produce'] as const)('asks each %s candidate of every declared scan for something else', async (call) => {
    const sections = await Promise.all(lenses.map((lens) => added(call, { lens })));
    expect(lenses.length).toBeGreaterThan(1);
    expect(new Set(sections).size).toBe(lenses.length);
    // Every declared lens has a brief of its own rather than only its name.
    for (const section of sections) expect(section).not.toContain('point of view named');
  });

  it('is asked for by name when it has no brief', async () => {
    expect(await added('decide', { lens: 'cheapest-to-run' })).toContain('"cheapest-to-run"');
  });
});
