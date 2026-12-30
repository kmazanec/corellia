import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { Trace } from '../src/components/Trace';
import type { WireEvent } from '../src/factory';

const collected = (over: Partial<WireEvent> = {}): WireEvent => ({
  seq: 3,
  event: { type: 'worktree-collected', at: 1, goalId: 'j', treeId: 'j', branch: 'tree/j', commits: ['a', 'b'] },
  ...over,
});
const trace = (event: WireEvent) => renderToStaticMarkup(<Trace jobId="j" events={[event]} caughtUpAt={0} showGoal={false} />);

it('marks a shortened event with its real size and counts, and offers all of it', () => {
  const page = trace(collected({ shortened: { bytes: 250_000, lists: { commits: 5_000 } } }));
  expect(page).toContain('5000 commit(s)');
  expect(page).toMatch(/<button[^>]*aria-expanded="false"[^>]*>shortened · show all 244\.1 KB<\/button>/);
});

it('says nothing of the kind about an event that came whole', () => {
  const page = trace(collected());
  expect(page).toContain('2 commit(s)');
  expect(page).not.toContain('shortened');
});
