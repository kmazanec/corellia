/**
 * Reading a pull request from GitHub: what becomes of what CI and people say on
 * it, whose words count, and which answers are not the factory's to act on.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { FACTORY_COMMENT_MARKER, type PullRequestRecord } from '../src/factory.js';
import type { AppRegistry } from '../src/identity/app-registry.js';
import type { ReadyRepo } from '../src/proposals/ready-repos.js';
import { PullRequestReader, type Reading } from '../src/pull-requests/pull-request-reader.js';
import { APP, FakeGitHub } from './fake-github.js';
import { FACTORY_BOT, type FakePull } from './fake-pull-requests.js';

const REPO = 'acme/widgets';
const BRANCH = 'corellia/add-search';
const START = Date.parse('2026-12-30T12:00:00Z');
const MINUTE = 60_000;

describe('reading a pull request', () => {
  let now: number;
  let github: FakeGitHub;
  let installation: number;
  let repo: ReadyRepo;
  let pull: FakePull;
  let reader: PullRequestReader;

  beforeEach(() => {
    now = START;
    github = new FakeGitHub(() => now);
    installation = github.install(github.org('acme'), ['widgets']);
    const repoId = String(github.repo(REPO).id);
    repo = { repo: REPO, repoId, orgId: '1', installationId: installation, defaultBranch: 'main', ceilingUsd: null, declaredScripts: {}, declaredCaptures: {}, followPullRequests: true };
    github.repos.merge(REPO, 'README.md');
    for (const login of ['ana', 'ben']) github.allow(github.user(login), REPO, 'push');
    github.allow(github.user('reader'), REPO, 'triage');
    github.user('stranger');
    pull = github.pulls.open(REPO, 7, BRANCH);
    reader = new PullRequestReader({ apps: { required: async () => APP } as AppRegistry, fetchImpl: github.fetch, now: () => now });
  });

  const record = (over: Partial<PullRequestRecord> = {}): PullRequestRecord => ({
    pullRequest: { openedBy: 'job-1', url: pull.url, number: 7, branch: BRANCH },
    openedAt: START,
    standing: null,
    revisions: [],
    answers: new Map(),
    directed: null,
    allowedUsd: 0,
    conclusion: null,
    ...over,
  });
  const read = async (over: Partial<PullRequestRecord> = {}): Promise<Reading> => (await reader.read(repo, record(over)))!;
  const feedback = async (over?: Partial<PullRequestRecord>) => (await read(over)).snapshot.feedback.map(({ id, by, text }) => ({ id, by, text }));

  describe('what CI says', () => {
    it('is the latest of each name, from check runs and statuses alike', async () => {
      pull.check('test', 'failure');
      now += MINUTE;
      pull.check('test', 'success');
      pull.check('build', null);
      pull.check('deploy preview', 'cancelled');
      pull.check('docs', 'skipped');
      pull.status('legacy-ci', 'error', 'Out of memory');
      const { checks } = (await read()).snapshot;
      expect(checks.map((c) => [c.name, c.state]).sort()).toEqual([
        ['build', 'running'],
        ['deploy preview', 'unanswered'],
        ['docs', 'passed'],
        ['legacy-ci', 'failed'],
        ['test', 'passed'],
      ]);
      expect(checks.find((c) => c.name === 'legacy-ci')).toMatchObject({ output: 'Out of memory', finishedAt: START + MINUTE });
    });

    it('has a failed job\'s summary, annotations, and the end of its log up to the error', async () => {
      const lines = Array.from({ length: 60_000 }, (_, i) => `2026-12-30T12:00:00.0000000Z line ${i}`);
      const log = [...lines, '2026-12-30T12:00:01.0000000Z \u001b[31mexpected 2, got 3\u001b[0m', '2026-12-30T12:00:01.0000000Z ##[error]Process completed with exit code 1.', '2026-12-30T12:00:02.0000000Z Cleaning up'].join('\n');
      pull.check('test', 'failure', {
        summary: '1 test failed',
        annotations: [
          { path: 'src/a.ts', start_line: 4, end_line: 4, annotation_level: 'failure', title: null, message: 'expected 2, got 3' },
          { path: '.github', start_line: 1, end_line: 1, annotation_level: 'notice', title: null, message: 'a new runner image is coming' },
        ],
        log,
      });
      const [check] = (await read()).snapshot.checks;
      expect(check!.output).toMatch(/^1 test failed\n\nsrc\/a\.ts:4: expected 2, got 3\n\n…\nline \d+\n/);
      expect(check!.output).toMatch(/line 59999\nexpected 2, got 3\n##\[error\]Process completed with exit code 1\.$/);
      expect(check!.output.length).toBeLessThan(7_000);
      expect(github.pulls.leaked).toEqual([]);
    });

    it('is read once for each finished run, and again when its log could not be fetched', async () => {
      pull.check('test', 'failure', { log: 'boom' });
      const logs = () => github.calls.filter((path) => path.endsWith('/logs')).length;
      const reachable = github.pulls.download.bind(github.pulls);
      github.pulls.download = (url, headers) => {
        if (reachable(url, headers) !== null) throw new TypeError('fetch failed');
        return null;
      };
      expect((await read()).snapshot.checks[0]!.output).toBe('');
      github.pulls.download = reachable;
      expect((await read()).snapshot.checks[0]!.output).toBe('boom');
      await read();
      expect(logs()).toBe(2);
    });

    it('never holds a credential that CI printed', async () => {
      const token = `ghp_${'a1B2'.repeat(9)}`;
      pull.check('test', 'failure', { summary: `used ${token}`, log: `$ curl -H "Authorization: Bearer ${token}"\n##[error]failed` });
      expect((await read()).snapshot.checks[0]!.output).not.toContain(token);
    });

    it('is still read where the installation withholds job logs and statuses', async () => {
      github.withhold(installation, 'actions');
      github.withhold(installation, 'statuses');
      pull.status('legacy-ci', 'failure');
      pull.check('test', 'failure', { summary: '1 test failed', log: 'boom' });
      pull.review('ana', 'COMMENTED', 'Rename this');
      const { snapshot } = await read();
      expect(snapshot.checks).toMatchObject([{ name: 'test', state: 'failed', output: '1 test failed' }]);
      expect(snapshot.feedback).toHaveLength(1);
    });

    it('names what fails on the base branch too, and asks only when something fails', async () => {
      github.repos.check(REPO, { test: 'failure', lint: 'success' });
      pull.check('test', 'success');
      expect((await read()).snapshot.failingOnBase).toEqual([]);
      expect(github.calls.some((path) => path.includes('heads%2Fmain'))).toBe(false);
      now += MINUTE;
      pull.check('test', 'failure');
      expect((await read()).snapshot).toMatchObject({ failingOnBase: ['test'], unansweredOnBase: [] });
      github.repos.check(REPO, { deploy: 'cancelled', lint: 'action_required' });
      expect((await read()).snapshot).toMatchObject({ failingOnBase: [], unansweredOnBase: ['deploy', 'lint'] });
    });
  });

  describe('whose words count', () => {
    it('are people\'s who can write to the repo, and nobody else\'s in any form', async () => {
      const bot = github.user('helpful[bot]');
      github.allow(bot, REPO, 'admin');
      for (const login of ['stranger', 'reader', 'helpful[bot]']) {
        pull.review(login, 'CHANGES_REQUESTED', `OUTSIDE review`, [{ path: 'src/a.ts', line: 1, body: 'OUTSIDE line' }]);
        pull.say(login, '/corellia OUTSIDE request');
        pull.say(login, '/corellia stop');
      }
      pull.review('ana', 'CHANGES_REQUESTED', 'Please split this up');
      const reading = await read();
      expect(reading.snapshot.feedback.map((f) => f.by)).toEqual(['ana']);
      expect(reading.snapshot.directions).toEqual([]);
      expect(JSON.stringify(reading)).not.toMatch(/OUTSIDE|stranger|helpful/);
    });

    it('are asked about again at every look, so access that was taken away counts', async () => {
      pull.review('ana', 'COMMENTED', 'Rename this');
      expect(await feedback()).toHaveLength(1);
      github.disallow(github.user('ana'), REPO);
      expect(await feedback()).toEqual([]);
    });

    it('are never the factory\'s own, by the log\'s word or by the marker', async () => {
      const comment = pull.comment('ana', 'src/a.ts', 3, 'Why?');
      const answer = pull.comment('ben', 'src/a.ts', 3, 'Because the list is short.', comment.id);
      pull.comment('ben', 'src/a.ts', 3, `Done.\n${FACTORY_COMMENT_MARKER}`, comment.id);
      pull.say('ben', `/corellia said this itself\n${FACTORY_COMMENT_MARKER}`);
      const answers = new Map([['comment-1', { outcome: 'answered' as const, at: START, replyId: answer.id }]]);
      expect((await feedback({ answers })).map((f) => f.text)).toEqual(['Why?']);
      const quoting = pull.comment('ana', 'src/a.ts', 3, `> Done.\n> ${FACTORY_COMMENT_MARKER}\nNot quite`, comment.id);
      expect((await feedback({ answers })).map((f) => f.id)).toContain(`comment-${quoting.id}`);
    });
  });

  describe('what they ask for', () => {
    it('is comments on lines and reviews, from the moment the review was submitted', async () => {
      const review = pull.review('ana', 'CHANGES_REQUESTED', 'Two things', [{ path: 'src/a.ts', line: 12, body: 'Rename this' }]);
      const [line] = pull.lines;
      line!.created_at = new Date(START - 30 * MINUTE).toISOString();
      expect((await read()).snapshot.feedback).toEqual([
        { id: `comment-${line!.id}`, githubId: line!.id, on: 'line', by: 'ana', path: 'src/a.ts', line: 12, at: START, text: 'Rename this' },
        { id: `review-${review.id}`, githubId: review.id, on: 'review', by: 'ana', at: START, text: 'Two things' },
      ]);
    });

    it('is nothing in a review that approves or was dismissed, or in a resolved thread', async () => {
      pull.review('ana', 'APPROVED', 'Lovely', [{ path: 'src/a.ts', line: 1, body: 'A nit, up to you' }]);
      pull.review('ana', 'DISMISSED', 'No longer true', [{ path: 'src/a.ts', line: 2, body: 'Nor is this' }]);
      const settled = pull.comment('ben', 'src/a.ts', 3, 'Rename this');
      pull.comment('ben', 'src/a.ts', 3, 'Never mind', settled.id);
      pull.resolved.add(settled.id);
      expect(await feedback()).toEqual([]);
    });

    it('counts a thread as open when GraphQL cannot say', async () => {
      pull.resolved.add(pull.comment('ben', 'src/a.ts', 3, 'Rename this').id);
      github.pulls.graphqlDown = true;
      expect(await feedback()).toHaveLength(1);
    });

    it('comes with what people and the factory said before it in its thread', async () => {
      const first = pull.comment('ana', 'src/a.ts', 3, 'Why a list?');
      const answer = pull.comment(FACTORY_BOT, 'src/a.ts', 3, `It is short.\n\n${FACTORY_COMMENT_MARKER}`, first.id);
      pull.comment('stranger', 'src/a.ts', 3, 'OUTSIDE', first.id);
      const last = pull.comment('ana', 'src/a.ts', 3, 'It will not stay short', first.id);
      const answers = new Map([[`comment-${first.id}`, { outcome: 'answered' as const, at: START, replyId: answer.id }]]);
      const texts = new Map((await feedback({ answers })).map((f) => [f.id, f.text]));
      expect(texts.get(`comment-${last.id}`)).toBe('Earlier in this thread:\nana: Why a list?\nThe factory: It is short.\n\nThe comment:\nIt will not stay short');
    });

    it('is, in the conversation, only what is addressed to the factory', async () => {
      pull.say('ana', 'Ben, what do you think of /corellia?');
      pull.say('ana', '/corelliawork on this');
      pull.say('ana', '/corellia');
      const asked = pull.say('ana', '/corellia  use the other library');
      now += MINUTE;
      const stop = pull.say('ben', '/corellia stop');
      now += MINUTE;
      const resume = pull.say('ana', '/Corellia Resume.\nand rename the flag');
      const { snapshot } = await read();
      expect(snapshot.feedback.map(({ id, on, text }) => [id, on, text])).toEqual([
        [`conversation-${asked.id}`, 'conversation', 'use the other library'],
        [`conversation-${resume.id}`, 'conversation', 'and rename the flag'],
      ]);
      expect(snapshot.directions).toEqual([
        { githubId: stop.id, action: 'stop', by: 'ben', at: START + MINUTE },
        { githubId: resume.id, action: 'resume', by: 'ana', at: START + 2 * MINUTE },
      ]);
    });

    it('is not what tells it to stop or go on, which counts wherever it is written', async () => {
      const onLine = pull.comment('ana', 'src/a.ts', 3, '/corellia stop');
      now += MINUTE;
      const approving = pull.review('ben', 'APPROVED', '/corellia resume\nI like the rest');
      now += MINUTE;
      const asking = pull.review('ana', 'CHANGES_REQUESTED', '/corellia stop\nThis is the wrong approach');
      now += MINUTE;
      const inThread = pull.comment('ben', 'src/a.ts', 3, '/corellia resume', onLine.id);
      pull.resolved.add(onLine.id);
      const { feedback: asked, directions } = (await read()).snapshot;
      expect(directions.map(({ githubId, action, by }) => [githubId, action, by])).toEqual([
        [onLine.id, 'stop', 'ana'],
        [approving.id, 'resume', 'ben'],
        [asking.id, 'stop', 'ana'],
        [inThread.id, 'resume', 'ben'],
      ]);
      expect(asked.map(({ id, text }) => [id, text])).toEqual([[`review-${asking.id}`, 'This is the wrong approach']]);
      pull.resolved.clear();
      expect((await read()).snapshot.feedback).toHaveLength(1);
    });
  });

  describe('a pull request that has ended', () => {
    it('says who merged it, as which commit, and the last thing a reviewer wrote', async () => {
      pull.review('ana', 'APPROVED', 'Ship it');
      now += MINUTE;
      pull.say('stranger', 'OUTSIDE');
      const sha = pull.merge('ben');
      expect((await read()).snapshot).toMatchObject({ state: 'merged', ending: { by: 'ben', at: START + MINUTE, mergeSha: sha, lastWord: 'Ship it' } });
    });

    it('says who closed it', async () => {
      pull.say('ana', 'We went another way');
      now += MINUTE;
      pull.say('ana', '/corellia stop');
      pull.close('ana');
      expect((await read()).snapshot).toMatchObject({ state: 'closed', ending: { by: 'ana', mergeSha: null, lastWord: 'We went another way' } });
    });
  });

  it('is only asked whether it has ended where pull requests are not followed', async () => {
    repo = { ...repo, followPullRequests: false };
    pull.check('test', 'failure');
    pull.review('ana', 'COMMENTED', 'Rename this');
    expect((await read()).snapshot).toMatchObject({ state: 'open', checks: [], feedback: [], ending: null });
    pull.merge('ana');
    expect((await read()).snapshot).toMatchObject({ state: 'merged', ending: { by: 'ana', lastWord: 'Rename this' } });
  });

  it('is not the factory\'s to act on from a fork, another branch, another repo, or without access', async () => {
    const ours = record();
    expect(await reader.read({ ...repo, repoId: '999999' }, ours)).toBeNull();
    expect(await reader.read(repo, { ...ours, pullRequest: { ...ours.pullRequest, branch: 'corellia/other' } })).toBeNull();
    pull.fromRepoId = 4711;
    expect(await reader.read(repo, ours)).toBeNull();
    pull.fromRepoId = null;
    expect(await reader.read(repo, ours)).not.toBeNull();
    github.withhold(installation, 'pull_requests');
    now += 61 * MINUTE;
    expect(await reader.read(repo, ours)).toBeNull();
  });
});
