/** What the log says of a pull request, and whose events count. */

import { describe, expect, it } from 'vitest';

import { parsePullRequestUrl, projectPullRequests } from '../../src/pull-requests/record.js';
import { answered, BRANCH, concluded, DAY, directed, HEAD, NOW, opened, ORIGIN, pushed, recordOf, revised, stood, URL } from './fixtures.js';

describe('projectPullRequests', () => {
  it('names the root job as the opener, not the leaf that called GitHub', () => {
    expect(recordOf()).toEqual({
      pullRequest: { openedBy: ORIGIN, url: URL, number: 12, branch: BRANCH },
      openedAt: NOW - 2 * DAY,
      standing: null,
      revisions: [],
      answers: new Map(),
      directed: null,
      allowedUsd: 0,
      conclusion: null,
    });
  });

  it('gathers where it stands, its revisions, their answers, and what people told it', () => {
    const record = recordOf(
      stood('settling', NOW - 5),
      revised(1, ['comment-1', 'check-x']),
      pushed(1),
      answered(1, 'comment-1', { outcome: 'answered', replyId: 77 }),
      revised(2, ['comment-2']),
      answered(2, 'comment-2', { outcome: 'declined' }),
      answered(2, 'comment-1', { outcome: 'declined', at: 9 }),
      revised(3, ['comment-3']),
      answered(3, 'comment-3'),
      directed('stop', NOW - 4),
      directed('resume', NOW - 3, 5),
      directed('resume', NOW - 2, 2.5),
      stood('ready', NOW - 1),
    );
    expect(record.standing).toEqual({ is: 'ready', reason: 'It was ready.', headSha: HEAD, since: NOW - 1 });
    // An answer of `done` may be about a change that was there already: only a push says who made one.
    expect(record.revisions.map((r) => [r.jobId, r.round, r.items, r.pushes])).toEqual([
      ['limiter-revision-1', 1, ['comment-1', 'check-x'], [HEAD]],
      ['limiter-revision-2', 2, ['comment-2'], []],
      ['limiter-revision-3', 3, ['comment-3'], []],
    ]);
    expect(record.answers.get('comment-1')).toEqual({ outcome: 'declined', at: 9, replyId: null });
    expect(record.directed).toEqual({ action: 'resume', by: 'ada', at: NOW - 2 });
    expect(record.allowedUsd).toBe(7.5);
  });

  it('takes nothing from a job that has no say in it', () => {
    const bystander = { ...answered(1, 'comment-1'), jobId: 'somebody-else' };
    const unstamped = { ...answered(1, 'comment-1'), jobId: null };
    const otherOpener = stood('ready', NOW);
    otherOpener.event.goalId = 'somebody-else';
    const record = recordOf(revised(1, ['comment-1']), bystander, unstamped, otherOpener, pushed(1, { branch: 'main' }));
    expect(record.answers.size).toBe(0);
    expect(record.standing).toBeNull();
    expect(record.revisions[0]!.pushes).toEqual([]);
  });

  it('has no record of one no job opened, or that is not on github.com', () => {
    expect(projectPullRequests([opened({}, null), stood('ready', NOW)])).toEqual([]);
    expect(projectPullRequests([opened({ url: 'https://git.acme.test/acme/widgets/pull/12' })])).toEqual([]);
  });

  it('starts over when the url is opened again, because the repo behind it was made anew', () => {
    const records = projectPullRequests([opened(), revised(1, ['comment-1']), opened({ at: NOW }, 'second'), stood('ready', NOW)]);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ pullRequest: { openedBy: 'second' }, revisions: [], standing: null });
  });

  it('forgets that it was closed once it stands again, and never that it was merged', () => {
    expect(recordOf(concluded('closed', { by: 'ada', reason: 'No.' })).conclusion).toEqual({ is: 'closed', at: NOW - DAY, by: 'ada', sha: null, reason: 'No.' });
    expect(recordOf(concluded('closed'), stood('ready', NOW)).conclusion).toBeNull();
    expect(recordOf(concluded('merged'), stood('ready', NOW)).conclusion?.is).toBe('merged');
    expect(recordOf(concluded('merged'), concluded('reverted')).conclusion?.is).toBe('reverted');
  });
});

describe('parsePullRequestUrl', () => {
  it('reads the repo and the number, and nothing else', () => {
    expect(parsePullRequestUrl(URL)).toEqual({ repo: 'acme/widgets', number: 12 });
    for (const url of [`${URL}/files`, 'http://github.com/a/b/pull/1', 'https://github.com/a/b/issues/1', 'https://github.com.evil.test/a/b/pull/1', 'https://github.com/a/b/pull/0', '']) {
      expect(parsePullRequestUrl(url), url).toBeNull();
    }
  });
});
