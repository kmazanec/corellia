/** What a question left open in the log says about the commission that asked it. */

import { expect, it } from 'vitest';

import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { openParks } from '../../src/listener/questions.js';
import { makeGoal } from '../engine/stubs.js';

it.each([
  ['revise-pr', { rootType: 'revise-pr' }],
  ['map-repo', { rootType: 'map-repo' }],
  ['improve-factory', { rootType: 'improve-factory' }],
  ['deliver-intent', {}],
])('resumes a parked %s as what it was', async (type, named) => {
  const store = new InMemoryEventStore();
  const goal = makeGoal({ id: 'job', type, parentId: null });
  await store.append({ type: 'goal-received', at: 1, goalId: 'job', goal });
  const brief = { question: 'Which?', options: ['a', 'b'], links: [], deadlineMs: 1_000, onTimeout: 'deny' as const };
  await store.append({ type: 'parked', at: 2, goalId: 'job', brief, ttlMs: 1_000, heldBy: 'daemon' });
  const parks = await openParks(store, 'daemon');
  expect(parks.map(({ input }) => ('rootType' in input ? { rootType: input.rootType } : {}))).toEqual([named]);
});
