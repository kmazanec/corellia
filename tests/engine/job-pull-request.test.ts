/** `open_pr` for a job that runs more than once: whichever run opens the pull request, there is one. */

import { expect, it } from 'vitest';

import type { Goal } from '../../src/contract/goal.js';
import type { ToolImpl } from '../../src/contract/tool.js';
import { onePerJob } from '../../src/engine/job-pull-request.js';
import { sanitizeTreeId } from '../../src/engine/worktree.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';

const tree = sanitizeTreeId('job-1');
const goal = {} as Goal;

it('is refused with the address of the one an earlier run opened, even while this run was at work', async () => {
  const store = new InMemoryEventStore();
  let opened = 0;
  const openPr = { def: { name: 'open_pr', description: '', parameters: {} }, execute: async () => ({ ok: true, output: String(++opened) }) } as ToolImpl;
  const second = onePerJob(openPr, { rootGoalId: 'job-1', treeId: `${tree}-2`, store });
  const pr = (treeId: string, url: string) => store.append({ type: 'pr-opened', at: 1, goalId: 'ship', treeId, branch: `tree/${treeId}`, url });

  await pr(sanitizeTreeId('job-10'), 'https://github.com/acme/widgets/pull/1');
  await pr(`${tree}-2`, 'https://github.com/acme/widgets/pull/2'); // this run's own, which open_pr itself answers for
  expect(await second.execute(goal, {})).toMatchObject({ ok: true });

  await pr(tree, 'https://github.com/acme/widgets/pull/3');
  expect(await second.execute(goal, {})).toMatchObject({ ok: false, output: expect.stringContaining('https://github.com/acme/widgets/pull/3') });
  expect(opened).toBe(1);
});
