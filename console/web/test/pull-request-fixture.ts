import type { PullRequest, Revision } from '../src/api/pull-requests';

const DAY = 24 * 60 * 60_000;
export const AT = 1_800_000_000_000;

/** An open pull request that is ready, after one revision, as the API shows it. */
export const PULL_REQUEST: PullRequest = {
  url: 'https://github.com/acme/widgets/pull/42',
  number: 42,
  repo: 'acme/widgets',
  branch: 'tree/job-1',
  title: 'Add rate limiting',
  openedBy: 'job-1',
  openedAt: AT - DAY,
  beingWritten: false,
  standing: { is: 'ready', reason: 'Its checks pass, nothing is unanswered, and it merges cleanly.', since: AT },
  ended: null,
  revisions: [
    {
      jobId: 'job-1-revision-1',
      round: 1,
      status: 'done',
      costUsd: 0.4,
      queuedAt: AT - DAY / 2,
      items: [
        { id: 'comment-1', kind: 'comment', by: 'mara', check: null, outcome: 'done' },
        { id: 'check-1', kind: 'check', by: null, check: 'test', outcome: 'done' },
      ],
    },
  ],
  directed: null,
  money: { allowedUsd: 10, spentUsd: 2.4, leftUsd: 7.6 },
  unwatched: null,
};

export const REVISION: Revision = {
  pullRequest: PULL_REQUEST,
  round: 1,
  items: [
    { id: 'comment-1', kind: 'comment', by: 'mara', check: null, path: 'src/a.ts', line: 3, text: 'Rename this.', outcome: 'done', answer: { text: 'Renamed.', at: AT, sha: 'c0ffee1234567890' } },
    { id: 'check-1', kind: 'check', by: null, check: 'test', path: null, line: null, text: '1 failed', outcome: null, answer: null },
  ],
};
