/** Requires a live Postgres (DATABASE_URL); the suite is skipped without one. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';

import { projectPullRequests, type LoggedEvent } from '../../src/pull-requests/record.js';
import type { PullRequestRecord } from '../../src/pull-requests/types.js';
import { ensureJobSchema } from '../../src/substrate/job-schema.js';
import { insertJob } from '../../src/substrate/pg-enqueue.js';
import { appendEvent } from '../../src/substrate/pg-event-store.js';
import { readPullRequests } from '../../src/substrate/pg-pull-requests.js';
import { answered, concluded, DAY, directed, HEAD, NOW, opened, pushed, revised, stood } from '../pull-requests/fixtures.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];

/** The job `job`'s own pull request, going through `events`. Everything in the fixtures is about one, so its names are made over. */
function story(job: string, number: number, events: LoggedEvent[], repo = 'widgets'): LoggedEvent[] {
  const mine = (text: string): string => text.replaceAll('acme/widgets/pull/12', `acme/${repo}/pull/${number}`).replaceAll('limiter', job);
  return JSON.parse(mine(JSON.stringify([opened(), ...events]))) as LoggedEvent[];
}

describe.skipIf(!DB_URL)('reading pull requests back from the log', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;
  let all: PullRequestRecord[];

  const stories = [
    story('open', 1, [stood('settling', 1), revised(1, ['comment-1']), pushed(1), answered(1, 'comment-1'), stood('revising', 2), directed('resume', 3, 4), revised(2, ['check-x']), stood('ready', 5)]),
    story('merged-now', 2, [stood('ready', 1), concluded('merged', { at: NOW - DAY })]),
    story('merged-long-ago', 3, [concluded('merged', { at: NOW - 20 * DAY })]),
    story('reverted', 4, [concluded('merged', { at: NOW - 3 * DAY }), concluded('reverted', { at: NOW - DAY })]),
    story('closed', 5, [stood('ready', 1), concluded('closed')]),
    story('reopened', 6, [concluded('closed'), stood('settling', 6)]),
    story('elsewhere', 1, [], 'gadgets'),
    story('first-owner', 7, [revised(1, ['comment-1'])]),
    story('second-owner', 7, [stood('settling', 7)]),
  ];

  beforeAll(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'pulls'));
    await ensureJobSchema(pool);
    const jobs = ['open', 'merged-now', 'merged-long-ago', 'reverted', 'closed', 'reopened', 'elsewhere', 'first-owner', 'second-owner'];
    for (const id of jobs) {
      const [repo, repoId, orgId] = id === 'elsewhere' ? ['acme/gadgets', '71', '7'] : ['acme/widgets', '70', '7'];
      await insertJob(pool, { id, title: id, spec: {}, scope: [], budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 } }, repo!, { repoId: repoId!, orgId: orgId! }, 1);
    }
    // Turn about, as one log holds them.
    const log: LoggedEvent[] = [];
    for (let i = 0; i < Math.max(...stories.map((s) => s.length)); i++) log.push(...stories.flatMap((s) => (s[i] === undefined ? [] : [s[i]!])));
    // Neither of these was opened by a job on the queue.
    const strangers = [...story('no-such-job', 8, [stood('ready', 1)]), ...story('open', 9, []).map((l) => ({ ...l, jobId: null }))];
    for (const { jobId, event } of [...log, ...strangers]) await appendEvent(pool, event, jobId === null ? null : { jobId, workerId: 'w' });
    all = projectPullRequests(log);
  });
  afterAll(async () => {
    await drop();
  });

  const openers = (records: PullRequestRecord[]): string[] => records.map((r) => r.pullRequest.openedBy);

  it('gives what the projection of the whole log gives', async () => {
    expect(openers(all)).toEqual(['open', 'merged-now', 'merged-long-ago', 'reverted', 'closed', 'reopened', 'elsewhere', 'second-owner']);
    expect(all[0]!.revisions.map((r) => r.pushes)).toEqual([[HEAD], []]);
    expect(await readPullRequests(pool)).toEqual(all);
  });

  it('narrows by url, by opener, and by repo and org', async () => {
    for (const record of all) {
      const { url, openedBy } = record.pullRequest;
      expect(await readPullRequests(pool, { urls: [url] })).toEqual([record]);
      expect(await readPullRequests(pool, { openedBy: [openedBy, 'nobody'] })).toEqual([record]);
    }
    expect(await readPullRequests(pool, { urls: [] })).toEqual([]);
    expect(await readPullRequests(pool, { openedBy: ['first-owner'] })).toEqual([]);
    expect(openers(await readPullRequests(pool, { repo: { repoId: '71', orgId: '7' } }))).toEqual(['elsewhere']);
    expect(await readPullRequests(pool, { repo: { repoId: '70', orgId: '8' } })).toEqual([]);
  });

  it('tells the ended from the rest, and how and when the ended did', async () => {
    expect(await readPullRequests(pool, { concluded: false })).toEqual(all.filter((r) => r.conclusion === null));
    expect(await readPullRequests(pool, { concluded: true })).toEqual(all.filter((r) => r.conclusion !== null));
    expect(openers(await readPullRequests(pool, { ended: { as: 'merged', since: NOW - 14 * DAY } }))).toEqual(['merged-now']);
    expect(openers(await readPullRequests(pool, { ended: { as: 'merged', since: NOW - 20 * DAY }, repo: { repoId: '70', orgId: '7' } }))).toEqual(['merged-now', 'merged-long-ago']);
    expect(openers(await readPullRequests(pool, { ended: { as: 'closed', since: NOW - DAY } }))).toEqual(['closed']);
    expect(await readPullRequests(pool, { ended: { as: 'closed', since: NOW - DAY + 1 } })).toEqual([]);
  });
});
