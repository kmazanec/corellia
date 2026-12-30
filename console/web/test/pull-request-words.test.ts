import { describe, expect, it } from 'vitest';

import { newsOf, type PullRequest } from '../src/api/pull-requests';
import type { FactoryEvent, Job } from '../src/factory';
import { describeEvent } from '../src/lib/describe-event';
import { givenInShort, headingOf, outcomeOf, saidOf, whatIsLeft } from '../src/lib/pull-request-words';
import { AT, PULL_REQUEST, REVISION } from './pull-request-fixture';

const said = (over: Partial<PullRequest>) => saidOf({ ...PULL_REQUEST, ...over });
const standing = (is: NonNullable<PullRequest['standing']>['is']) => ({ is, reason: `It is ${is}.`, since: AT });

describe('where a pull request stands', () => {
  it('is a person\'s turn when it is ready or stuck, and the factory\'s while it works', () => {
    const turns = (['ready', 'stuck', 'revising', 'settling', 'stopped'] as const).map((is) => said({ standing: standing(is) }));
    expect(turns.map((s) => s.turn)).toEqual(['person', 'person', 'factory', 'factory', 'nobody']);
    expect(turns.map((s) => s.sentence)).toEqual(['It is ready.', 'It is stuck.', 'It is revising.', 'It is settling.', 'It is stopped.']);
    // No two read the same, whatever their colour.
    expect(new Set(turns.map((s) => s.label)).size).toBe(5);
  });

  it('says why one that has no standing has none', () => {
    expect(said({ standing: null })).toMatchObject({ turn: 'factory', sentence: 'The factory has not looked at it yet.' });
    expect(said({ standing: null, beingWritten: true })).toMatchObject({ turn: 'factory', sentence: expect.stringContaining('still at work') });
    expect(said({ standing: null, unwatched: 'repo-not-enabled' })).toMatchObject({ turn: 'nobody', sentence: expect.stringContaining('acme/widgets is not enabled') });
    expect(said({ unwatched: 'not-followed' })).toMatchObject({ turn: 'nobody', sentence: expect.stringContaining('leave pull requests on acme/widgets alone') });
  });

  it('says at once what a person told the factory, until it has acted on it', () => {
    const told = (action: 'stop' | 'resume', at: number) => ({ action, by: 'ada', at });
    expect(said({ directed: told('stop', AT + 1) })).toMatchObject({ turn: 'nobody', sentence: 'ada told the factory to leave this pull request alone.' });
    expect(said({ standing: standing('stopped'), directed: told('resume', AT + 1) })).toMatchObject({ turn: 'factory', sentence: expect.stringContaining('about to look again') });
    // One that is still stuck after another try says why.
    expect(said({ standing: standing('stuck'), directed: told('resume', AT + 1) })).toMatchObject({ turn: 'person', sentence: 'It is stuck.' });
    expect(said({ directed: told('stop', AT - 1) }).label).toBe('Ready to merge');
  });

  it('says how one ended, and quotes a reviewer as text', () => {
    const ended = (as: 'merged' | 'closed' | 'reverted', reason: string | null = null) => said({ standing: null, ended: { as, by: 'ben', at: AT, reason } });
    expect([ended('merged'), ended('closed'), ended('closed', 'Not now'), ended('reverted')].map((s) => [s.turn, s.label, s.sentence])).toEqual([
      ['over', 'Merged', 'It was merged by ben.'],
      ['over', 'Closed', 'It was closed by ben without being merged.'],
      ['over', 'Closed', 'It was closed by ben without being merged. The last thing a reviewer wrote: “Not now”'],
      ['over', 'Reverted', 'It was merged, and then taken back out by ben.'],
    ]);
  });
});

it('says what is left to spend, or that the envelope says so', () => {
  expect(whatIsLeft(PULL_REQUEST.money)).toBe('$7.60 is left of the $10.00 that may be spent on it.');
  expect(whatIsLeft({ allowedUsd: null, spentUsd: 2.4, leftUsd: null })).toContain('standing envelope');
});

describe('what a revision was given', () => {
  it('fits on a line', () => {
    const [comment, check] = REVISION.items as [(typeof REVISION.items)[number], (typeof REVISION.items)[number]];
    const conflict = { kind: 'conflict' as const, by: null, check: null };
    expect(givenInShort([comment])).toBe('a comment by mara');
    expect(givenInShort([comment, { ...comment, by: 'ben' }, check, conflict])).toBe('2 comments by mara and ben, a failed check (test) and a merge conflict');
    expect(headingOf(comment)).toBe('mara commented on src/a.ts, line 3');
    expect(headingOf(check)).toBe('The check “test” failed');
  });

  it('tells an answer that may still come from one that will not', () => {
    expect([outcomeOf({ outcome: null }, false).label, outcomeOf({ outcome: null }, true).label]).toEqual(['No answer yet', 'No answer']);
  });
});

it('has news when the job that opened one logs something, or a revision moves on, and for nothing else', () => {
  const job = (jobId: string, lastSeq: number, status = 'done') => ({ jobId, lastSeq, status }) as Job;
  const news = (...jobs: Job[]) => newsOf([PULL_REQUEST], jobs);
  const before = news(job('job-1', 5), job('job-1-revision-1', 9, 'running'));
  expect(news(job('job-1', 5), job('job-1-revision-1', 10, 'running'), job('other', 11))).toBe(before);
  expect(news(job('job-1', 6), job('job-1-revision-1', 9, 'running'))).not.toBe(before);
  expect(news(job('job-1', 5), job('job-1-revision-1', 9, 'done'))).not.toBe(before);
});

it('gives each thing that happens to a pull request a line in the trace', () => {
  const about = { at: AT, goalId: 'job-1', url: PULL_REQUEST.url };
  const lines: [FactoryEvent, string, string][] = [
    [{ type: 'pr-standing-changed', ...about, standing: 'stuck', reason: 'A check still fails.', headSha: 'a' }, 'pr·stuck', 'A check still fails.'],
    [{ type: 'pr-revision-queued', ...about, jobId: 'job-1-revision-1', round: 1, items: ['a', 'b'], headSha: 'a' }, 'pr·revision', 'revision 1 is queued as job job-1-revision-1, with 2 thing(s) to deal with'],
    [{ type: 'pr-directed', ...about, action: 'stop', by: 'ada' }, 'pr·stop', 'ada told the factory to leave it alone'],
    [{ type: 'pr-directed', ...about, action: 'resume', by: 'ada', allowUsd: 4 }, 'pr·resume', 'ada told the factory to go on, with $4.00 more to spend'],
    [{ type: 'pr-concluded', ...about, conclusion: 'closed', by: 'ben', reason: 'Not now' }, 'pr·closed', `${PULL_REQUEST.url} by ben — Not now`],
    [{ type: 'review-item-answered', ...about, item: 'comment-1', outcome: 'out-of-scope', text: 'That is another job.' }, 'answer·outside this work', 'That is another job.'],
  ];
  for (const [event, kind, text] of lines) expect(describeEvent(event), event.type).toMatchObject({ kind, text });
});
