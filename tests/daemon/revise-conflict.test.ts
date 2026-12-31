/** A worker merges the base branch into one of the factory's own pull requests that conflicts with it (ADR-066). */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ReviewItem } from '../../src/contract/pull-request.js';
import { buildLiveRegistry } from '../../src/daemon/live-engine.js';
import { checkConformance } from '../../src/eventlog/conformance.js';
import type { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { recordedRuns } from '../../src/replay/recorded-run.js';
import { replayRun } from '../../src/replay/replay-run.js';
import { holdsUnfinishedWork } from '../../src/workspace/eviction.js';
import { startGitHost, type GitHost } from '../workspace/git-host.js';
import { BRANCH, eventsOf, JOB, onLine, openPullRequest, REPO, revision, runJob, startAlone, TOKEN, worker, type Script } from './revision-world.js';

let dir: string;
let host: GitHost;
let savedEnv: NodeJS.ProcessEnv;
let store: InMemoryEventStore;
let head: string;

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  savedEnv = { ...process.env };
  dir = mkdtempSync(join(tmpdir(), 'corellia-conflict-'));
  host = await startGitHost(dir);
  host.token = TOKEN;
  process.env['GIT_CONFIG_GLOBAL'] = host.configPath;
  process.env['GIT_ALLOW_PROTOCOL'] = 'http:file';
  ({ store, head } = await openPullRequest(host));
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

const CONFLICT: ReviewItem = { id: 'conflict', kind: 'conflict', text: 'The branch no longer merges cleanly into main.' };

const onMain = (files: Record<string, string>): string => host.commit(REPO, files, 'main', 'main');
const branchHead = (): string => host.git(REPO, 'rev-parse', BRANCH);
const parentsOf = (sha: string): string[] => host.git(REPO, 'rev-list', '--parents', '-1', sha).split(' ').slice(1);
const limiter = (): string => host.git(REPO, 'show', `${BRANCH}:src/limiter.ts`);
const cloneOf = (name: string): string => {
  const clones = join(dir, name, 'repos', 'acme');
  const slot = readdirSync(clones, { recursive: true, encoding: 'utf8' }).find((path) => path.endsWith('/.git'));
  return join(clones, slot!.replace(/\/\.git$/, ''));
};

/** Every commit on the pull request that has a marker in one of its files. */
const commitsWithMarkers = (): string[] =>
  host.git(REPO, 'rev-list', BRANCH).split('\n').filter((sha) => {
    try {
      return host.git(REPO, 'grep', '-l', '-E', '^(<<<<<<<|=======|>>>>>>>|[|]{7})', sha) !== '';
    } catch {
      return false;
    }
  });

const answers = (...given: [item: string, outcome: string, text: string][]) => ({
  name: 'answer_review',
  args: { answers: given.map(([item, outcome, text]) => ({ item, outcome, text })) },
});

const BOTH = 'export const limit = 5;\nexport const window = 60;\n';

const resolves: Script = {
  plan: 'change',
  writes: BOTH,
  ship: [{ name: 'push_branch' }, answers(['conflict', 'done', 'The limit and the window are both there now.'])],
};

/** Everything the revision logged conforms and replays. */
async function expectWellFormed(): Promise<void> {
  const events = (await store.list()).filter((e) => e.goalId.startsWith(JOB));
  expect(checkConformance(events)).toEqual([]);
  for (const run of recordedRuns(events)) {
    expect((await replayRun(run, buildLiveRegistry().registry)).outcome).toEqual({ kind: 'reproduced' });
  }
}

it('merges the base branch, and answers only for what it resolved', async () => {
  // The base also moved outside the commissioned scope, in words no commit of the factory's may have.
  const base = onMain({ 'src/limiter.ts': 'export const window = 60;\n', 'lib/other.ts': '// See docs/iterations for why.\n', 'notes/plan.md': 'See docs/iterations for why.\n' });
  const w = worker(store, dir, resolves);
  const job = await runJob(store, w, revision(head, [CONFLICT]));
  expect(job, w.lines.join('\n')).toMatchObject({ state: 'done' });

  const pushed = branchHead();
  expect(parentsOf(pushed)).toEqual([head, base]);
  expect(`${limiter()}\n`).toBe(BOTH);
  expect(host.git(REPO, 'show', `${BRANCH}:notes/plan.md`)).toContain('docs/iterations');
  expect(host.git(REPO, 'log', '-1', '--format=%s', pushed)).toBe(`Merge branch 'main' into ${BRANCH}`);
  expect(commitsWithMarkers()).toEqual([]);
  expect((await eventsOf(store, 'branch-pushed')).map((e) => e.sha)).toEqual([pushed]);

  expect(await eventsOf(store, 'review-item-answered')).toMatchObject([{ item: 'conflict', outcome: 'done', sha: pushed }]);
  expect(w.posts).toMatchObject([{ body: expect.stringContaining(`Done in ${pushed.slice(0, 12)}.`) as string }]);
  expect((await eventsOf(store, 'files-touched')).flatMap((e) => e.files)).toEqual([{ path: 'src/limiter.ts', inScope: true }]);
  expect((await eventsOf(store, 'review-manifest')).flatMap((e) => e.manifest.files.map((f) => f.path))).toEqual(['src/limiter.ts']);
  expect((await eventsOf(store, 'diff-recorded')).flatMap((e) => e.diff.files.map((f) => f.path))).toEqual(['src/limiter.ts']);

  // Whoever plans, resolves, answers, or judges is told what is in conflict.
  const told = w.prompts.filter((prompt) => prompt.includes('The base branch is merged into the worktree') && prompt.includes('> \\"src/limiter.ts\\"'));
  for (const reader of ['Revise the open pull request', '"name":"write_file"', '"name":"answer_review"', '"name":"verdict"']) {
    expect(told.some((prompt) => prompt.includes(reader)), reader).toBe(true);
  }
  await expectWellFormed();
  expect(await holdsUnfinishedWork(cloneOf('w1'))).toBe(false);
  expect(JSON.stringify({ log: await store.list(), job, lines: w.lines, prompts: w.prompts })).not.toContain(TOKEN);
});

it('pushes nothing while a marker is left, and says where it is', async () => {
  onMain({ 'src/limiter.ts': 'export const window = 60;\n' });
  const w = worker(store, dir, { ...resolves, writes: 'export const limit = 5;\n=======\nexport const window = 60;\n>>>>>>> the-base-branch\n' });
  const job = await runJob(store, w, revision(head, [CONFLICT]));
  expect(job.state).toBe('failed');
  const refusal = w.prompts.find((prompt) => prompt.includes('the merge of the base branch is not finished'))!;
  expect(JSON.parse(refusal)).toMatchObject({ messages: expect.arrayContaining([expect.objectContaining({ role: 'tool', content: expect.stringContaining('"src/limiter.ts":2: =======\n"src/limiter.ts":4: >>>>>>> the-base-branch') as string })]) as unknown[] });
  expect(branchHead()).toBe(head);
  expect(host.git(REPO, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n').sort()).toEqual(['main', BRANCH]);
  expect(await eventsOf(store, 'branch-pushed')).toEqual([]);
  expect(await eventsOf(store, 'review-item-answered')).toEqual([]);
  expect(w.posts).toEqual([]);
});

it.each([
  ['outside the commissioned scope', 'README.md', ['widgets, limited\n', 'widgets, by the hour\n'], 'outside what the pull request was commissioned to change'],
  ['not text', 'src/limiter.ts', ['limit \0ours', 'limit \0theirs'], 'files in conflict are not text'],
] as const)('leaves a conflict alone that is %s, and delivers the rest', async (_what, path, [ours, theirs], why) => {
  head = host.commit(REPO, { [path]: ours }, BRANCH, BRANCH);
  onMain({ [path]: theirs });
  const item = onLine(7, 'Please add the window.');
  const w = worker(store, dir, {
    ...resolves,
    ship: [
      { name: 'push_branch' },
      answers(['comment-7', 'done', 'Added.'], ['conflict', 'done', 'Merged.']),
      answers(['comment-7', 'done', 'Added.'], ['conflict', 'declined', 'A person has to merge it.']),
    ],
  });
  const job = await runJob(store, w, revision(head, [item, CONFLICT]));
  expect(job, w.lines.join('\n')).toMatchObject({ state: 'done' });

  expect(parentsOf(branchHead())).toEqual([head]);
  expect(`${limiter()}\n`).toBe(BOTH);
  expect(w.prompts.some((prompt) => prompt.includes(`this work cannot do it: `) && prompt.includes(why) && prompt.includes(path))).toBe(true);
  expect(w.prompts.some((prompt) => prompt.includes('conflict can only be declined'))).toBe(true);
  expect((await eventsOf(store, 'review-item-answered')).map((e) => [e.item, e.outcome])).toEqual([['comment-7', 'done'], ['conflict', 'declined']]);
  await expectWellFormed();
});

it('does not merge again when a run died after it pushed the merge', async () => {
  const base = onMain({ 'src/limiter.ts': 'export const window = 60;\n' });
  let died!: () => void;
  const death = new Promise<void>((resolve) => (died = resolve));
  const lost = worker(store, dir, resolves, { name: 'lost', onPost: () => (died(), new Promise<void>(() => {})) });
  await startAlone(lost, revision(head, [CONFLICT]));
  await death;
  const pushed = branchHead();
  expect(parentsOf(pushed)).toEqual([head, base]);

  // The base branch has moved on since, in a way that conflicts again.
  onMain({ 'src/limiter.ts': 'export const window = 90;\n' });
  const next = worker(store, dir, { plan: 'answer only', ship: resolves.ship }, { name: 'next' });
  const job = await runJob(store, next, revision(head, [CONFLICT]));
  expect(job, next.lines.join('\n')).toMatchObject({ state: 'done' });
  expect(branchHead()).toBe(pushed);
  expect(next.prompts.some((prompt) => prompt.includes('An earlier run of this work merged the base branch in'))).toBe(true);
  expect(await eventsOf(store, 'review-item-answered')).toMatchObject([{ item: 'conflict', outcome: 'done', sha: pushed }]);
  expect(next.posts).toHaveLength(1);
});

it('keeps nothing of a merge it declined', async () => {
  onMain({ 'src/limiter.ts': 'export const window = 60;\n' });
  const w = worker(store, dir, { plan: 'answer only', ship: [answers(['conflict', 'done', 'Merged.']), answers(['conflict', 'declined', 'The two cannot both stand.'])] });
  const job = await runJob(store, w, revision(head, [CONFLICT]));
  expect(job, w.lines.join('\n')).toMatchObject({ state: 'done' });
  expect(w.prompts.some((prompt) => prompt.includes('the merge of the base branch is not on the pull request'))).toBe(true);
  expect(branchHead()).toBe(head);
  const clone = cloneOf('w1');
  expect(execFileSync('git', ['for-each-ref', '--format=%(objectname)', 'refs/heads/tree/'], { cwd: clone, encoding: 'utf8' }).trim()).toBe(head);
  expect(await holdsUnfinishedWork(clone)).toBe(false);
});
