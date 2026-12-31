import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { PullRequestList } from '../src/views/pull-request/PullRequestList';
import { RevisionPanel } from '../src/views/pull-request/RevisionPanel';
import { PULL_REQUEST, REVISION } from './pull-request-fixture';

const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
const page = (children: ReactNode) => renderToStaticMarkup(<RouterContextProvider router={router as never}>{children}</RouterContextProvider>);

it('shows what a reviewer wrote as text, with no link or markup in it', () => {
  const [comment, check] = REVISION.items as [(typeof REVISION.items)[number], (typeof REVISION.items)[number]];
  const text = '<img src=x onerror=alert(1)> [here](https://evil.example) https://evil.example';
  const shown = page(<RevisionPanel jobId="job-1-revision-1" revision={{ ...REVISION, items: [{ ...comment, by: '<b>mara</b>', path: 'https://evil.example', text, answer: { ...comment.answer!, text } }, check] }} />);
  expect(shown).toContain('&lt;img src=x onerror=alert(1)&gt; [here](https://evil.example)');
  expect(shown).not.toMatch(/<img|<b>/);
  expect([...shown.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual([PULL_REQUEST.url, '/jobs/job-1']);
});

it('says of a revision which pull request it is of, and what became of each thing it was given', () => {
  const shown = page(<RevisionPanel jobId="job-1-revision-1" revision={REVISION} />);
  for (const part of ['Revision 1 of a pull request', 'acme/widgets#42', 'Add rate limiting', 'mara commented on src/a.ts, line 3', '>Done<', 'Renamed.', 'c0ffee12', 'The check “test” failed', '>No answer<']) {
    expect(shown).toContain(part);
  }
});

it('lists a pull request with its standing in words, the way to its job, and the way to GitHub', () => {
  const shown = page(<PullRequestList pullRequests={[PULL_REQUEST]} />);
  for (const part of ['>Ready to merge<', 'Its checks pass, nothing is unanswered', '1 revision', 'href="/jobs/job-1"', `href="${PULL_REQUEST.url}"`]) expect(shown).toContain(part);
});
