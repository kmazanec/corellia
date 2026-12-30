/** A worker sees one of the factory's own pull requests through review (ADR-066). */

import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkConformance } from '../../src/eventlog/conformance.js';
import type { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { buildLiveRegistry } from '../../src/daemon/live-engine.js';
import type { AcceptanceCriterion } from '../../src/library/acceptance-criteria.js';
import { FACTORY_COMMENT_MARKER } from '../../src/pull-requests/comment-marker.js';
import { criteriaOf } from '../../src/pull-requests/governing-criteria.js';
import { wasOvertaken } from '../../src/pull-requests/overtaken.js';
import { recordedRuns } from '../../src/replay/recorded-run.js';
import { replayRun } from '../../src/replay/replay-run.js';
import { startGitHost, type GitHost } from '../workspace/git-host.js';
import {
  BRANCH, CARRIED, eventsOf, inTalk, JOB, MODEL_KEY, onLine, openPullRequest, PR, REPO, revision, runJob, startAlone, TOKEN, worker, type Script,
} from './revision-world.js';

let dir: string;
let host: GitHost;
let savedEnv: NodeJS.ProcessEnv;
let store: InMemoryEventStore;
let head: string;
let main: string;

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  savedEnv = { ...process.env };
  dir = mkdtempSync(join(tmpdir(), 'corellia-revise-'));
  host = await startGitHost(dir);
  host.token = TOKEN;
  process.env['GIT_CONFIG_GLOBAL'] = host.configPath;
  // The stand-in speaks http. An address its config does not rewrite must fail here, not reach GitHub.
  ({ store, head, main } = await openPullRequest(host));
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

const branchHead = (): string => host.git(REPO, 'rev-parse', BRANCH);
const branches = (): string[] => host.git(REPO, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n').sort();
const replies = (n: number): string => `https://api.github.com/repos/${REPO}/pulls/12/comments/${n}/replies`;
const CONVERSATION = `https://api.github.com/repos/${REPO}/issues/12/comments`;

const answers = (...given: [item: string, outcome: string, text: string][]) => ({
  name: 'answer_review',
  args: { answers: given.map(([item, outcome, text]) => ({ item, outcome, text })) },
});

/** Raises the limit, pushes it, and says so. */
const raisesTheLimit: Script = {
  plan: 'change',
  writes: 'export const limit = 10;\n',
  checklist: { criteria: [{ id: 'limits', claim: 'the limit is ten', check: { file: 'src/limiter.ts', anchor: 'limit = 10' } }] },
  ship: [{ name: 'push_branch' }, answers(['comment-7', 'done', 'The limit is now 10, as @ada asked.'])],
};

/** Everything the revision logged, after the first `since` events, conforms and replays. */
async function expectWellFormed(since = 0): Promise<void> {
  const events = (await store.list()).slice(since).filter((e) => e.goalId.startsWith(JOB));
  expect(events.length).toBeGreaterThan(0);
  expect(checkConformance(events)).toEqual([]);
  for (const run of recordedRuns(events)) {
    expect((await replayRun(run, buildLiveRegistry().registry)).outcome).toEqual({ kind: 'reproduced' });
  }
}

it('puts a commit on the pull request for a comment on a line, and answers in its thread', async () => {
  const w = worker(store, dir, raisesTheLimit);
  const job = await runJob(store, w, revision(head, [onLine(7, 'Please make the limit = 10.')]));
  expect(job, w.lines.join('\n')).toMatchObject({ state: 'done' });

  const pushed = branchHead();
  expect(host.git(REPO, 'show', `${BRANCH}:src/limiter.ts`)).toBe('export const limit = 10;');
  expect(host.git(REPO, 'merge-base', '--is-ancestor', head, pushed)).toBe('');
  expect(branches()).toEqual(['main', BRANCH]);
  expect(host.git(REPO, 'rev-parse', 'main')).toBe(main);

  expect(w.posts).toEqual([{ url: replies(7), auth: `Bearer ${TOKEN}`, body: expect.any(String) as string }]);
  const { body } = w.posts[0]!;
  expect(body.startsWith(FACTORY_COMMENT_MARKER)).toBe(true);
  expect(body).toContain(`Done in ${pushed.slice(0, 12)}.`);
  expect(body).not.toContain('@ada');
  expect(await eventsOf(store, 'review-item-answered')).toMatchObject([
    { goalId: `${JOB}/update`, url: PR, item: 'comment-7', outcome: 'done', text: 'The limit is now 10, as @ada asked.', sha: pushed, replyId: 901 },
  ]);
  expect((await eventsOf(store, 'branch-pushed')).map((e) => [e.branch, e.sha])).toEqual([[BRANCH, pushed]]);
  expect(await eventsOf(store, 'pr-opened')).toHaveLength(1);

  // Whoever plans, writes criteria, or answers has the items by id. The step that ships is not told to write files.
  const shown = (text: string) => w.prompts.filter((prompt) => prompt.includes(text));
  expect(shown('Revise the open pull request').length).toBeGreaterThan(0);
  expect(shown('CRITERIA CARRIED from the first delivery').length).toBeGreaterThan(0);
  const shipping = shown('"name":"answer_review"');
  expect(shipping.length).toBeGreaterThan(0);
  for (const prompt of shipping) {
    expect(prompt).toContain('[comment-7] a comment by');
    expect(prompt).not.toContain('your deliverable is the FILES');
    expect(prompt).not.toContain('"name":"open_pr"');
  }

  // The next revision is held to both, each under an id of its own.
  expect(criteriaOf(await store.list(), JOB)).toEqual([CARRIED, { id: 'limits*', claim: 'the limit is ten', check: { file: 'src/limiter.ts', anchor: 'limit = 10' } }]);
  await expectWellFormed();

  const readable = JSON.stringify({ log: await store.list(), job, lines: w.lines, prompts: w.prompts, posts: w.posts.map((p) => p.body) });
  for (const secret of [TOKEN, MODEL_KEY]) expect(readable.includes(secret)).toBe(false);
});

it('answers a question in the conversation, and leaves the branch as it is', async () => {
  const w = worker(store, dir, { plan: 'answer only', ship: [answers(['conversation-3', 'answered', 'Five a minute, for each client.'])] });
  const job = await runJob(store, w, revision(head, [inTalk(3, 'Is that a minute or an hour?')]));
  expect(job, w.lines.join('\n')).toMatchObject({ state: 'done' });
  expect(branchHead()).toBe(head);
  expect(await eventsOf(store, 'branch-pushed')).toEqual([]);
  expect(w.posts).toMatchObject([{ url: CONVERSATION, body: expect.stringContaining('Five a minute') as string }]);
  expect(w.posts[0]!.body).toContain(`${PR}#issuecomment-3`);
  await expectWellFormed();
});

it('leaves the commit a person pushed meanwhile alone, and says why it ended', async () => {
  let theirs = '';
  const w = worker(store, dir, {
    ...raisesTheLimit,
    beforeShip: () => (theirs = host.commit(REPO, { 'src/limiter.ts': 'export const limit = 7;\n' }, BRANCH)),
  });
  const job = await runJob(store, w, revision(head, [onLine(7, 'Please make the limit = 10.')]));
  expect(job.state).toBe('failed');
  expect(wasOvertaken({ state: job.state, detail: job.detail })).toBe(true);
  expect(branchHead()).toBe(theirs);
  expect(w.posts).toEqual([]);
  expect(await eventsOf(store, 'branch-pushed')).toEqual([]);
  expect(await eventsOf(store, 'worktree-preserved')).toHaveLength(1);
});

it('says only what is left to say when a run died between two answers', async () => {
  const items = [onLine(7, 'Please make the limit = 10.'), onLine(8, 'Why a constant?'), inTalk(3, 'Is that a minute?')];
  const ship = [
    { name: 'push_branch' },
    answers(['comment-7', 'done', 'It is ten.'], ['comment-8', 'answered', 'Nothing sets it yet.'], ['conversation-3', 'answered', 'It is.']),
  ];
  let died!: () => void;
  const death = new Promise<void>((resolve) => (died = resolve));
  const lost = worker(store, dir, { ...raisesTheLimit, ship }, {
    name: 'lost',
    onPost: (_post, n) => (n === 1 ? Promise.resolve() : (died(), new Promise<void>(() => {}))),
  });
  await startAlone(lost, revision(head, items));
  await death;
  const pushed = branchHead();
  expect(lost.posts.map((p) => p.url)).toEqual([replies(7)]);

  const next = worker(store, dir, { ...raisesTheLimit, ship }, { name: 'next' });
  const job = await runJob(store, next, revision(head, items));
  expect(job, next.lines.join('\n')).toMatchObject({ state: 'done' });
  expect(next.posts.map((p) => p.url)).toEqual([replies(8), CONVERSATION]);
  expect(branchHead()).toBe(pushed);
  expect((await eventsOf(store, 'review-item-answered')).map((e) => e.item)).toEqual(['comment-7', 'comment-8', 'conversation-3']);

  // With nothing left to answer there is nothing to ask a model.
  const logged = (await store.list()).length;
  const last = worker(store, dir, { plan: 'answer only', ship: [] }, { name: 'last' });
  expect(await runJob(store, last, revision(head, items))).toMatchObject({ state: 'done' });
  expect(last.prompts).toEqual([]);
  expect(last.posts).toEqual([]);
  await expectWellFormed(logged);
});

it('revises from a checkout the operator made, without moving it', async () => {
  const checkout = join(dir, 'checkout');
  host.token = null;
  await promisify(execFile)('git', ['clone', '-q', '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', `https://github.com/${REPO}.git`, checkout]);
  host.token = TOKEN;
  const w = worker(store, dir, raisesTheLimit);
  const job = await runJob(store, w, revision(head, [onLine(7, 'Please make the limit = 10.')]), w.pinned(checkout));
  expect(job, w.lines.join('\n')).toMatchObject({ state: 'done' });
  expect(host.git(REPO, 'show', `${BRANCH}:src/limiter.ts`)).toBe('export const limit = 10;');
  expect(execFileSync('git', ['rev-parse', 'HEAD', `refs/remotes/origin/${BRANCH}`], { cwd: checkout, encoding: 'utf8' }).split('\n')).toEqual([main, branchHead(), '']);
});

it('starts from what a person had already pushed when it was given the work', async () => {
  host.commit(REPO, { 'src/theirs.ts': 'export const theirs = true;\n' }, BRANCH);
  const w = worker(store, dir, raisesTheLimit);
  expect(await runJob(store, w, revision(head, [onLine(7, 'Please make the limit = 10.')])), w.lines.join('\n')).toMatchObject({ state: 'done' });
  expect(host.git(REPO, 'ls-tree', '--name-only', BRANCH, 'src/').split('\n')).toEqual(['src/limiter.ts', 'src/theirs.ts']);
});

describe('what it is held to', () => {
  const renames: Script = {
    plan: 'change',
    writes: 'export const ceiling = 5;\n',
    checklist: { criteria: [{ id: 'renamed', claim: 'it is called a ceiling', check: { file: 'src/limiter.ts', anchor: 'ceiling' } }] },
    ship: [{ name: 'push_branch' }, answers(['comment-7', 'done', 'It is a ceiling now.'])],
  };
  const asked = [onLine(7, 'Call it a ceiling, not a limit.')];

  it('is what the first delivery was held to, which the review alone does not undo', async () => {
    const w = worker(store, dir, renames);
    const job = await runJob(store, w, revision(head, asked));
    expect(job.state).toBe('failed');
    expect(job.detail).toContain('limits');
    expect(await eventsOf(store, 'criterion-overruled')).toEqual([]);
    expect((await eventsOf(store, 'round-assessed'))[0]!.diffDigest).toEqual(['unmet:limits']);
  });

  it('is less what a reviewer overrules, and the log says who did', async () => {
    const w = worker(store, dir, { ...renames, checklist: { ...renames.checklist, overruled: [{ criterion: 'limits', item: 'comment-7' }] } });
    expect(await runJob(store, w, revision(head, asked)), w.lines.join('\n')).toMatchObject({ state: 'done' });
    expect(await eventsOf(store, 'criterion-overruled')).toMatchObject([{ goalId: JOB, criterionId: 'limits', claim: 'it limits', item: 'comment-7' }]);
    expect(criteriaOf(await store.list(), JOB).map((c) => c.id)).toEqual(['renamed']);
    await expectWellFormed();
  });

  it('is not what a person had already changed on the branch, which it reports', async () => {
    host.commit(REPO, { 'src/limiter.ts': 'export const most = 5;\n' }, BRANCH);
    const w = worker(store, dir, { plan: 'answer only', ship: [answers(['conversation-3', 'answered', 'A minute.'])] });
    expect(await runJob(store, w, revision(head, [inTalk(3, 'A minute or an hour?')])), w.lines.join('\n')).toMatchObject({ state: 'done' });
    expect((await eventsOf(store, 'round-assessed'))[0]!.diffDigest).toEqual(['standing:limits']);
    const report = (await eventsOf(store, 'emitted')).find((e) => e.goalId === JOB)!.report;
    expect(report.standingFailures).toMatchObject([{ criterionId: 'limits', file: 'src/limiter.ts' }]);
    expect((await eventsOf(store, 'worktree-collected'))[0]!.commits).toEqual([]);
    await expectWellFormed();
  });

  it('is still what the pull request has never met, so that nothing asked for is let go', async () => {
    const ten: AcceptanceCriterion = { id: 'ten', claim: 'the limit is ten', check: { file: 'src/limiter.ts', anchor: 'limit = 10' } };
    const script: Script = { plan: 'answer only', ship: [answers(['conversation-3', 'answered', 'A minute.'])] };
    const w = worker(store, dir, script);
    const job = await runJob(store, w, revision(head, [inTalk(3, 'A minute or an hour?')], { unmet: ['ten'] }, [CARRIED, ten]));
    expect(job.state).toBe('failed');
    expect((await eventsOf(store, 'round-assessed'))[0]!.diffDigest).toEqual(['unmet:ten']);
    expect(w.prompts.join()).toContain('- ten (not met yet): the limit is ten');
  });

  it('is an answer to every item, and it says which has none', async () => {
    const w = worker(store, dir, { ...raisesTheLimit, ship: [{ name: 'push_branch' }] });
    const job = await runJob(store, w, revision(head, [onLine(7, 'Please make the limit = 10.')]));
    expect(job.state).toBe('failed');
    expect(job.detail).toContain('comment-7');
    expect(w.posts).toEqual([]);
    await expectWellFormed();
  });
});

const toTen = [onLine(7, 'Please make the limit = 10.')];

describe('a pull request it may not revise', () => {
  const refused: [string, () => Partial<Parameters<typeof revision>[2]>, string][] = [
    ['whose branch the factory never opened one from', () => ({ pullRequest: { ...ref(), branch: 'ada/spike' } }), 'the log does not say that the factory opened'],
    ['whose branch is the default one', () => ({ pullRequest: { ...ref(), branch: 'main', base: 'trunk' } }), 'main is the repo\'s default branch'],
    ['whose branch is no branch name', () => ({ pullRequest: { ...ref(), branch: 'a:main' } }), 'is not a branch name'],
    ['of another repo', () => ({ pullRequest: { ...ref(), url: 'https://github.com/acme/gears/pull/12' } }), 'the log does not say that the factory opened'],
    ['with another number than its address', () => ({ pullRequest: { ...ref(), number: 13, url: `${PR}` } }), 'does not say what to revise'],
  ];
  const ref = () => ({ openedBy: 'limiter', url: PR, number: 12, branch: BRANCH, base: 'main' });

  it.each(refused)('one %s', async (_what, over, reason) => {
    const w = worker(store, dir, raisesTheLimit);
    const job = await runJob(store, w, revision(head, toTen, over()));
    expect(job).toMatchObject({ state: 'blocked', detail: expect.stringContaining(reason) as string });
    expect(w.prompts).toEqual([]);
  });

  it('one that GitHub says is over, before any model is asked', async () => {
    const w = worker(store, dir, raisesTheLimit, { pull: () => ({ state: 'closed', merged: true, head: { ref: BRANCH } }) });
    const job = await runJob(store, w, revision(head, toTen));
    expect(job).toMatchObject({ state: 'failed', detail: expect.stringContaining(`${PR} has been merged`) as string });
    expect(w.prompts).toEqual([]);
  });

  it('one that is merged while the revision is at work, onto which nothing more goes', async () => {
    let merged = false;
    const w = worker(store, dir, { ...raisesTheLimit, beforeShip: () => void (merged = true) }, { pull: () => ({ state: merged ? 'closed' : 'open', merged, head: { ref: BRANCH } }) });
    const job = await runJob(store, w, revision(head, toTen));
    expect(job).toMatchObject({ state: 'failed', detail: expect.stringContaining(`${PR} has been merged`) as string });
    expect(host.git(REPO, 'rev-parse', BRANCH)).toBe(head);
    expect(w.posts).toEqual([]);
  });

  it('one whose branch is gone, even from under a run', async () => {
    const w = worker(store, dir, { ...raisesTheLimit, beforeShip: () => host.git(REPO, 'update-ref', '-d', `refs/heads/${BRANCH}`) });
    const underIt = await runJob(store, w, revision(head, toTen));
    expect(underIt).toMatchObject({ state: 'failed', detail: expect.stringContaining('is gone from the remote') as string });
    expect(branches()).toEqual(['main']);

    const after = await runJob(store, worker(store, dir, raisesTheLimit), revision(head, toTen));
    expect(after).toMatchObject({ state: 'blocked', detail: expect.stringContaining('no longer has its branch') as string });
  });
});

describe('what a revision goes by', () => {
  it('is the number in the repo of today, where the repo was renamed since the pull request was opened', async () => {
    const url = 'https://github.com/acme/gadgets/pull/12';
    await store.append({ type: 'pr-opened', at: 1, goalId: 'limiter/ship', treeId: 'limiter-0a1b2c3d', branch: BRANCH, url });
    const w = worker(store, dir, raisesTheLimit);
    const job = await runJob(store, w, revision(head, toTen, { pullRequest: { openedBy: 'limiter', url, number: 12, branch: BRANCH, base: 'main' } }));
    expect(job, w.lines.join('\n')).toMatchObject({ state: 'done' });
    expect(w.posts.map((post) => post.url)).toEqual([`https://api.github.com/repos/${REPO}/pulls/12/comments/7/replies`]);
  });

  it('is its own work: what a person pushed first is not something it has done', async () => {
    host.commit(REPO, { 'src/theirs.ts': 'export const theirs = true;\n' }, BRANCH);
    const w = worker(store, dir, { plan: 'answer only', ship: [answers(['comment-7', 'done', 'It is ten now.'])] });
    expect((await runJob(store, w, revision(head, toTen, {}, []))).state).toBe('failed');
    expect(w.posts).toEqual([]);
  });
});
