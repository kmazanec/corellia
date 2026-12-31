import { describe, expect, it } from 'vitest';
import type { DecisionBrief } from '../../src/contract/decision.js';
import { raiseBrief } from '../../src/engine/blocking.js';
import { makeGoal, MemoryEventStore } from './stubs.js';

const brief = (links: string[]): DecisionBrief => ({
  question: 'Which half?',
  options: ['a', 'b'],
  links,
  deadlineMs: 1,
  onTimeout: 'park',
});

describe('raiseBrief', () => {
  it('names the goal that asked first, whatever links a model wrote', async () => {
    const seen: string[][] = [];
    const store = new MemoryEventStore();
    for (const links of [[], ['docs/spec.md'], ['docs/spec.md', 'asker']]) {
      await raiseBrief({
        goal: makeGoal({ id: 'asker' }),
        brief: brief(links),
        store,
        now: () => 1,
        onBrief: async (raised) => {
          seen.push(raised.links);
          return 'park';
        },
      });
    }

    expect(seen).toEqual([['asker'], ['asker', 'docs/spec.md'], ['asker', 'docs/spec.md']]);
    expect(await store.list({ type: 'blocked' })).toHaveLength(3);
  });
});
