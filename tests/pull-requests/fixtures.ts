/** One pull request, `acme/widgets#12`, opened by the job `limiter`, and ways to say what happened to it. */

import type { FactoryEvent } from '../../src/contract/events.js';
import { projectPullRequests, type LoggedEvent } from '../../src/pull-requests/record.js';
import type { CheckSnapshot, Feedback, PullRequestRecord, PullRequestSnapshot, RevisionJob, RevisionTerms } from '../../src/pull-requests/types.js';

export const URL = 'https://github.com/acme/widgets/pull/12';
export const ORIGIN = 'limiter';
export const BRANCH = 'tree/limiter';
export const HEAD = 'a'.repeat(40);
export const MERGE = 'c'.repeat(40);

/** The moment everything is judged at. What came before is written as how long before. */
export const NOW = 1_800_000_000_000;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

type Of<T extends FactoryEvent['type']> = Extract<FactoryEvent, { type: T }>;
const about = { goalId: ORIGIN, url: URL };

export const opened = (over: Partial<Of<'pr-opened'>> = {}, jobId: string | null = ORIGIN): LoggedEvent => ({
  jobId,
  event: { type: 'pr-opened', at: NOW - 2 * DAY, goalId: `${jobId}/ship`, treeId: ORIGIN, branch: BRANCH, url: URL, ...over },
});

export const stood = (standing: Of<'pr-standing-changed'>['standing'], at: number, headSha = HEAD): LoggedEvent => ({
  jobId: null,
  event: { type: 'pr-standing-changed', at, ...about, standing, reason: `It was ${standing}.`, headSha },
});

export const revised = (round: number, items: string[], over: Partial<Of<'pr-revision-queued'>> = {}): LoggedEvent => ({
  jobId: null,
  event: { type: 'pr-revision-queued', at: NOW - DAY + round * HOUR, ...about, jobId: `${ORIGIN}-revision-${round}`, round, items, headSha: HEAD, ...over },
});

export const directed = (action: 'stop' | 'resume', at: number, allowUsd?: number): LoggedEvent => ({
  jobId: null,
  event: { type: 'pr-directed', at, ...about, action, by: 'ada', ...(allowUsd === undefined ? {} : { allowUsd }) },
});

export const concluded = (conclusion: Of<'pr-concluded'>['conclusion'], over: Partial<Of<'pr-concluded'>> = {}): LoggedEvent => ({
  jobId: null,
  event: { type: 'pr-concluded', at: NOW - DAY, ...about, conclusion, ...over },
});

export const answered = (round: number, item: string, over: Partial<Of<'review-item-answered'>> = {}): LoggedEvent => ({
  jobId: `${ORIGIN}-revision-${round}`,
  event: {
    type: 'review-item-answered',
    at: NOW - DAY + round * HOUR + 30 * MINUTE,
    goalId: `${ORIGIN}-revision-${round}/update`,
    url: URL,
    item,
    outcome: 'done',
    text: 'Done.',
    ...over,
  },
});

export const pushed = (round: number, over: Partial<Of<'branch-pushed'>> = {}): LoggedEvent => ({
  jobId: `${ORIGIN}-revision-${round}`,
  event: {
    type: 'branch-pushed',
    at: NOW - DAY + round * HOUR + 20 * MINUTE,
    goalId: `${ORIGIN}-revision-${round}/update`,
    treeId: 't',
    branch: BRANCH,
    remote: 'https://github.com/acme/widgets.git',
    sha: HEAD,
    ...over,
  },
});

/** What the log makes of these events, after the one that opened the pull request. */
export function recordOf(...events: LoggedEvent[]): PullRequestRecord {
  return projectPullRequests([opened(), ...events])[0]!;
}

export const comment = (n: number, over: Partial<Feedback> = {}): Feedback => ({
  id: `comment-${n}`,
  githubId: n,
  on: 'line',
  by: 'ada',
  path: 'src/limit.ts',
  line: 4,
  at: NOW - HOUR,
  text: `Please rename number ${n}.`,
  ...over,
});

export const check = (name: string, state: CheckSnapshot['state'], over: Partial<CheckSnapshot> = {}): CheckSnapshot => ({
  key: name,
  name,
  state,
  onBase: null,
  startedAt: NOW - 2 * HOUR,
  finishedAt: state === 'running' ? null : NOW - HOUR,
  output: state === 'failed' ? `${name} broke` : '',
  ...over,
});

/** A pull request with nothing wrong with it, but for what is given. */
export const snapshot = (over: Partial<PullRequestSnapshot> = {}): PullRequestSnapshot => ({
  state: 'open',
  draft: false,
  base: 'main',
  headSha: HEAD,
  mergeable: true,
  checks: [check('test', 'passed')],
  feedback: [],
  directions: [],
  ending: null,
  ...over,
});

/** A revision's job that is not named here ended well. */
export const terms = (over: Partial<RevisionTerms> = {}): RevisionTerms => ({ followed: true, leftUsd: 8, jobs: new Map(), now: NOW, ...over });
/** How the job of one round stands or ended. */
export const ended = (state: RevisionJob['state'], detail: string | null = null, round = 1): Partial<RevisionTerms> => ({
  jobs: new Map([[`${ORIGIN}-revision-${round}`, { state, detail }]]),
});
