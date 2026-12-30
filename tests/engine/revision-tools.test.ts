/**
 * The two tools a revision has on its pull request (ADR-066): `push_branch`, onto the
 * branch that is there, and `answer_review`. GitHub's git side is a local bare repo
 * and its REST side is an injected fetch.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FactoryEvent } from '../../src/contract/events.js';
import type { Goal } from '../../src/contract/goal.js';
import type { ReviewItem, RevisePrSpec } from '../../src/contract/pull-request.js';
import type { GitTokenResult } from '../../src/engine/git-token.js';
import type { BaseMerge } from '../../src/engine/revision/base-merge.js';
import { prBoundaryTools } from '../../src/engine/pr-boundary.js';
import type { FetchTransport } from '../../src/engine/pr-tools.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { FACTORY_COMMENT_MARKER } from '../../src/pull-requests/comment-marker.js';

const REPO = 'acme/widgets';
const URL = `https://github.com/${REPO}/pull/12`;
const BRANCH = 'tree/first';
const TOKEN = 'ghs_JOBSECRETTOKEN42';
const API = `https://api.github.com/repos/${REPO}`;

const ITEMS: ReviewItem[] = [
  { id: 'comment-7', kind: 'comment', githubId: 7, on: 'line', by: 'ada', path: 'src/a.ts', line: 3, text: 'Quoted.' },
  { id: 'comment-8', kind: 'comment', githubId: 8, threadOf: 6, on: 'line', by: 'ada', path: 'src/`a`.ts', line: 9, text: 'Quoted.' },
  { id: 'review-3', kind: 'comment', githubId: 3, on: 'review', by: 'ada', text: 'Quoted.' },
  { id: 'check-1', kind: 'check', name: 'test @ada', text: 'Quoted.' },
];

let dir: string;
let work: string;
let bare: string;
let store: InMemoryEventStore;
let start: string;

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const write = (path: string, content: string): void => writeFileSync(join(work, path), content);
const remoteHead = (): string => git(bare, 'rev-parse', BRANCH);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'corellia-revision-tools-'));
  [work, bare] = [join(dir, 'work'), join(dir, 'bare')];
  git(dir, 'init', '-q', '-b', 'main', work);
  git(work, 'config', 'user.email', 'test@example.com');
  git(work, 'config', 'user.name', 'Test');
  write('README.md', 'widgets\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'init');
  git(work, 'checkout', '-qb', BRANCH);
  write('a.ts', '// See docs/iterations for why.\nexport const a = 1;\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'feature');
  start = git(work, 'rev-parse', 'HEAD');
  git(dir, 'clone', '-q', '--bare', work, bare);
  process.env['GIT_CONFIG_GLOBAL'] = join(dir, 'gitconfig');
  git(dir, 'config', '--global', `url.${bare}.insteadOf`, `https://github.com/${REPO}.git`);
  git(work, 'update-ref', `refs/remotes/origin/${BRANCH}`, start);
  git(work, 'checkout', '-qb', 'tree/again');
  store = new InMemoryEventStore();
});

afterEach(() => {
  delete process.env['GIT_CONFIG_GLOBAL'];
  rmSync(dir, { recursive: true, force: true });
});

const opened: FactoryEvent = { type: 'pr-opened', at: 1, goalId: 'first/ship', treeId: 'first', branch: BRANCH, url: URL };

interface Post {
  url: string;
  body: string;
}

/** The tools of a revision's tree, bound to the repos above. */
async function revising(options: { items?: ReviewItem[]; merge?: BaseMerge; branch?: string; opened?: boolean; tokens?: GitTokenResult[]; github?: (post: Post) => number; pull?: () => object } = {}) {
  const { items = ITEMS, branch = BRANCH, tokens = [], github = () => 201 } = options;
  if (options.opened !== false) await store.append(opened);
  const posts: Post[] = [];
  const asked: string[] = [];
  const fetchTransport: FetchTransport = async (url, init) => {
    if (init.method === undefined) {
      asked.push(url);
      const { status = 200, ...body } = { state: 'open', head: { ref: branch }, ...options.pull?.() } as { status?: number };
      return { ok: status === 200, status, json: async () => body };
    }
    const post = { url, body: (JSON.parse(String(init.body)) as { body: string }).body };
    const status = github(post);
    if (status === 201) posts.push(post);
    return { ok: status === 201, status, json: async () => (status === 201 ? { id: 500 + posts.length } : { message: 'No.' }) };
  };
  const spec: RevisePrSpec = {
    pullRequest: { openedBy: 'first', url: URL, number: 12, branch, base: 'main' },
    headSha: start,
    commissioned: { title: 'Add a', spec: {} },
    items,
    criteria: [],
  };
  const ends: string[] = [];
  const tools = prBoundaryTools({
    config: {
      prBoundary: {
        repoSlug: REPO,
        defaultBranch: 'main',
        fetchTransport,
        gitToken: { repo: REPO, token: async () => tokens.shift() ?? { ok: true, token: TOKEN } },
      },
      revision: { spec, startSha: start, beforeSha: start, ...(options.merge === undefined ? {} : { merge: options.merge }) },
    },
    worktree: { treeId: 'again', branch: 'tree/again', root: work, repoRoot: work, goalId: 'again', baseSha: start },
    store,
    now: () => 5,
    ended: (reason) => ends.push(reason.message),
  });
  const run = (name: string, args: Record<string, unknown> = {}) => tools.find((tool) => tool.def.name === name)!.execute({ id: 'again/update' } as Goal, args);
  return { tools, posts, ends, asked, push: () => run('push_branch'), answer: (...answers: Record<string, unknown>[]) => run('answer_review', { answers }) };
}

const saying = (item: string, outcome: string, text = 'So it is.') => ({ item, outcome, text });
const everything = (outcome = 'answered') => ITEMS.map(({ id }) => saying(id, outcome));
const recorded = async () => (await store.list({ type: 'review-item-answered' })) as Extract<FactoryEvent, { type: 'review-item-answered' }>[];

it('has no way to open a pull request', async () => {
  expect((await revising()).tools.map((tool) => tool.def.name)).toEqual(['push_branch', 'answer_review']);
});

describe('push_branch', () => {
  it('puts the work on top of what is there, and names what it changed', async () => {
    const { push } = await revising();
    write('b.ts', 'export const b = 2;\n');
    const { ok, output } = await push();
    expect({ ok, output }).toMatchObject({ ok: true, output: expect.stringContaining('b.ts') as string });
    const head = remoteHead();
    expect(git(bare, 'rev-parse', `${head}^`)).toBe(start);
    expect(git(work, 'rev-parse', `refs/remotes/origin/${BRANCH}`)).toBe(head);
    expect(git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n')).toEqual(['main', BRANCH]);
    expect(await store.list({ type: 'branch-pushed' })).toMatchObject([{ branch: BRANCH, treeId: 'again', sha: head }]);
    expect(await push()).toMatchObject({ ok: true, output: expect.stringContaining('nothing to push') as string });
    expect(await store.list({ type: 'branch-pushed' })).toHaveLength(1);
  });

  it('holds what it adds, and only that, to every gate', async () => {
    const { push, ends } = await revising();
    write('b.ts', '// See docs/iterations for why.\n');
    expect(await push()).toMatchObject({ ok: false, output: expect.stringMatching(/process-clean gate rejected[^]*b\.ts/) as string });
    git(work, 'reset', '-q', '--hard', start);
    write('b.ts', `export const key = 'ghp_9fK2mQ7xLp4RtV8wZ3nB6cY1dH5jS0aG2eUi';\n`);
    expect(await push()).toMatchObject({ ok: false, output: expect.stringContaining('b.ts') as string });
    expect(remoteHead()).toBe(start);
    expect(ends).toEqual([]);
  });

  it('ends the run when somebody has pushed since, and leaves their commit', async () => {
    const { push, ends } = await revising();
    git(work, 'checkout', '-q', '--detach');
    write('theirs.ts', 'export const theirs = true;\n');
    git(work, 'add', '.');
    git(work, 'commit', '-qm', 'theirs');
    const theirs = git(work, 'rev-parse', 'HEAD');
    git(work, 'push', '-q', bare, `HEAD:refs/heads/${BRANCH}`);
    git(work, 'checkout', '-q', 'tree/again');
    write('b.ts', 'export const b = 2;\n');
    expect(await push()).toMatchObject({ ok: false, output: expect.stringMatching(/Somebody pushed[^]*do not try again/) as string });
    expect(ends).toHaveLength(1);
    expect(remoteHead()).toBe(theirs);
  });

  it.each([
    ['the default branch', { branch: 'main' }, "main is the repo's default branch"],
    ['a branch the factory opened nothing from', { branch: 'ada/spike' }, 'the log does not say that the factory opened'],
    ['a pull request the log does not have', { opened: false }, 'the log does not say that the factory opened'],
    ['what is not a branch name', { branch: `${BRANCH}:refs/heads/main` }, 'is not a branch name'],
  ])('refuses %s', async (_what, options, reason) => {
    const { push, answer, posts } = await revising(options);
    const before = git(bare, 'for-each-ref');
    write('b.ts', 'export const b = 2;\n');
    expect(await push()).toMatchObject({ ok: false, output: expect.stringContaining(reason) as string });
    expect((await answer(...everything())).ok).toBe(false);
    expect(git(bare, 'for-each-ref')).toBe(before);
    expect(posts).toEqual([]);
  });
});

describe('answer_review', () => {
  it('replies in the thread of a comment on a line, and answers the rest in one comment', async () => {
    const { push, answer, posts } = await revising();
    write('b.ts', 'export const b = 2;\n');
    await push();
    const head = remoteHead();
    const result = await answer(
      saying('comment-7', 'done', 'Renamed it, @ada.'),
      saying('comment-8', 'declined', 'It is <!-- hidden --> used by @acme/core.'),
      saying('review-3', 'out-of-scope', 'That is work of its own.'),
      saying('check-1', 'answered', 'It fails without this change too.'),
    );
    expect(result).toMatchObject({ ok: true });
    // The second is a reply itself, and GitHub takes replies to the comment that began its thread.
    expect(posts.map((p) => p.url)).toEqual([`${API}/pulls/12/comments/7/replies`, `${API}/pulls/12/comments/6/replies`, `${API}/issues/12/comments`]);
    for (const { body } of posts) {
      expect(body.startsWith(`${FACTORY_COMMENT_MARKER}\n`)).toBe(true);
      expect(body.split('<!--')).toHaveLength(2);
      expect(body).not.toMatch(/@\w/);
    }
    expect(posts[0]!.body).toContain(`Done in ${head.slice(0, 12)}. Renamed it`);
    expect(posts[1]!.body).toContain('Not changed. It is');
    expect(posts[2]!.body).toContain(`[The review](${URL}#pullrequestreview-3) by \`ada\`**\n\nOutside what this pull request is for. That is work of its own.`);
    expect(posts[2]!.body).toContain('**The failing check `test @\u200bada`**\n\nIt fails without this change too.');
    expect((await recorded()).map((e) => [e.item, e.outcome, e.text, e.sha, e.replyId])).toEqual([
      ['comment-7', 'done', 'Renamed it, @ada.', head, 501],
      ['comment-8', 'declined', 'It is <!-- hidden --> used by @acme/core.', undefined, 502],
      ['review-3', 'out-of-scope', 'That is work of its own.', undefined, 503],
      ['check-1', 'answered', 'It fails without this change too.', undefined, 503],
    ]);
  });

  it('answers in the conversation when the thread is gone', async () => {
    const { answer, posts } = await revising({ github: ({ url }) => (url.includes('/6/') ? 404 : 201) });
    expect((await answer(...everything())).ok).toBe(true);
    expect(posts.map((p) => p.url)).toEqual([`${API}/pulls/12/comments/7/replies`, `${API}/issues/12/comments`]);
    expect(posts[1]!.body).toContain("The comment by `ada` on `src/'a'.ts`");
    expect(await recorded()).toHaveLength(4);
  });

  it('keeps an answer to a length somebody will read', async () => {
    const { answer, posts } = await revising({ items: ITEMS.slice(0, 1) });
    await answer(saying('comment-7', 'answered', 'long '.repeat(5_000)));
    expect(posts[0]!.body.length).toBeLessThan(4_200);
    expect((await recorded())[0]!.text).toHaveLength(4_000);
  });

  const conflict: ReviewItem = { id: 'conflict', kind: 'conflict', text: 'Quoted.' };
  const SECRET = 'ghp_9fK2mQ7xLp4RtV8wZ3nB6cY1dH5jS0aG2eUi';
  const refused: [string, ReviewItem[], Record<string, unknown>[], RegExp][] = [
    ['with an item left out', ITEMS, everything().slice(1), /no answer for comment-7\./],
    ['to an item there is not', ITEMS, [...everything(), saying('comment-99', 'answered')], /there is no item "comment-99"/],
    ['given twice', ITEMS, [...everything(), saying('comment-7', 'declined')], /comment-7 is answered twice/],
    ['with no such outcome', ITEMS, everything('fixed'), /the outcome for comment-7 must be one of/],
    ['with no words', ITEMS, [...everything().slice(1), saying('comment-7', 'answered', ' ')], /the answer to comment-7 has no text/],
    ['of done with nothing pushed', ITEMS, everything('done'), /this revision has pushed nothing/],
    ['with a secret value in it', ITEMS, [...everything().slice(1), saying('comment-7', 'answered', `Use ${SECRET}.`)], /the answer to comment-7 contains a secret value/],
    ['in the factory\'s own terms', ITEMS, [...everything().slice(1), saying('comment-7', 'answered', 'See docs/iterations.')], /speaks of how the work was run/],
    ['of anything but declined to a conflict', [conflict], [saying('conflict', 'answered')], /conflict can only be declined/],
  ];
  it.each(refused)('posts nothing for an answer %s', async (_what, items, answers, reason) => {
    const { answer, posts } = await revising({ items });
    const { ok, output } = await answer(...answers);
    expect(ok).toBe(false);
    expect(output).toMatch(reason);
    expect(output).not.toContain(SECRET);
    expect(posts).toEqual([]);
    expect(await recorded()).toEqual([]);
  });

  // What the base branch had when it was merged: on the pull request from the start, or a commit it never got.
  const [THERE, NOT_THERE] = [(): string => git(work, 'rev-parse', 'main'), (): string => git(work, 'commit-tree', 'main^{tree}', '-m', 'theirs')];
  const merges: [string, () => BaseMerge | undefined, string, RegExp | null][] = [
    ['done, once the merge is on the pull request', () => ({ is: 'pushed', baseSha: THERE() }), 'done', null],
    ['nothing else then', () => ({ is: 'pushed', baseSha: THERE() }), 'declined', /the outcome for conflict is "done"/],
    ['not done before', () => ({ is: 'pushed', baseSha: NOT_THERE() }), 'done', /not on the pull request\. Call push_branch first/],
    ['answered, when there is none any more', () => ({ is: 'not-needed', why: 'it merges cleanly' }), 'answered', null],
    ['not done then', () => ({ is: 'not-needed', why: 'it merges cleanly' }), 'done', /"answered": it merges cleanly, and nothing was merged/],
    ['declined, when it could not be merged', () => ({ is: 'not-possible', why: 'it is not text' }), 'declined', null],
    ['nothing else then', () => ({ is: 'not-possible', why: 'it is not text' }), 'answered', /can only be declined[^]*because it is not text/],
    ['declined, when nobody tried', () => undefined, 'done', /can only be declined/],
  ];
  it.each(merges)('says of a conflict: %s', async (_what, merge, outcome, reason) => {
    const made = merge();
    const { push, answer, posts } = await revising({ items: [conflict], ...(made === undefined ? {} : { merge: made }) });
    write('b.ts', 'export const b = 2;\n');
    await push();
    const { ok, output } = await answer(saying('conflict', outcome));
    expect({ ok, output }).toMatchObject({ ok: reason === null, output: expect.stringMatching(reason ?? /answered conflict/) as string });
    expect(posts).toHaveLength(reason === null ? 1 : 0);
  });

  it('is not done while the work is only here', async () => {
    const { answer, posts } = await revising();
    write('b.ts', 'export const b = 2;\n');
    expect((await answer(...everything('done'))).output).toContain('changes that are not committed');
    git(work, 'add', '.');
    git(work, 'commit', '-qm', 'round 0');
    expect((await answer(...everything('done'))).output).toContain('committed and not pushed');
    expect(posts).toEqual([]);
  });

  it('says nothing twice when GitHub fails between two posts, and shows no token', async () => {
    let down = true;
    const github = ({ url }: Post): number => {
      if (down && url.includes('/6/')) throw new Error(`connect failed for ${TOKEN}`);
      return 201;
    };
    const { answer, posts } = await revising({ github });
    const first = await answer(...everything());
    expect(first).toMatchObject({ ok: false, output: expect.stringContaining('call again with the same answers') as string });
    expect(first.output).not.toContain(TOKEN);
    expect((await recorded()).map((e) => e.item)).toEqual(['comment-7']);

    down = false;
    expect((await answer(...everything())).ok).toBe(true);
    expect(posts.filter((p) => p.url.includes('/7/'))).toHaveLength(1);
    expect(await answer()).toMatchObject({ ok: true, output: expect.stringContaining('already answered') as string });
    expect(posts).toHaveLength(3);
    expect(JSON.stringify(await store.list())).not.toContain(TOKEN);
  });

  it('stops when the job is taken away between two posts', async () => {
    const had: GitTokenResult = { ok: true, token: TOKEN };
    const { answer, posts } = await revising({ tokens: [had, had, { ok: false, reason: 'this worker lost the job' }] });
    expect(await answer(...everything())).toMatchObject({ ok: false, output: expect.stringContaining('this worker lost the job') as string });
    expect(posts).toHaveLength(1);
  });
});

describe('while a revision is at work', () => {
  const stop = (action: 'stop' | 'resume', at: number): FactoryEvent => ({ type: 'pr-directed', at, goalId: 'first', url: URL, action, by: 'ada' });

  const over: [string, { pull?: () => object }, FactoryEvent[], string][] = [
    ['has been merged', { pull: () => ({ state: 'closed', merged: true }) }, [], `${URL} has been merged`],
    ['has been closed', { pull: () => ({ state: 'closed', merged: false }) }, [], `${URL} has been closed`],
    ['cannot be seen any more', { pull: () => ({ status: 404 }) }, [], 'no pull request #12'],
    ['is from another branch', { pull: () => ({ head: { ref: 'ada/spike' } }) }, [], `is not from ${BRANCH}`],
    ['is to be left alone', {}, [stop('resume', 2), stop('stop', 3)], 'told the factory to leave'],
  ];
  it.each(over)('nothing goes onto a pull request that %s, and the run ends', async (_what, options, directed, reason) => {
    const { push, answer, posts, ends } = await revising(options);
    for (const event of directed) await store.append(event);
    write('b.ts', 'export const b = 2;\n');
    expect(await push()).toMatchObject({ ok: false, output: expect.stringContaining(reason) as string });
    expect(await answer(...everything())).toMatchObject({ ok: false, output: expect.stringContaining(reason) as string });
    expect(remoteHead()).toBe(start);
    expect(posts).toEqual([]);
    expect(ends[0]).toContain(reason);
  });

  it('it goes on where a person said to resume, and asks GitHub each time', async () => {
    const { push, answer, asked, ends } = await revising();
    for (const event of [stop('stop', 2), stop('resume', 3)]) await store.append(event);
    write('b.ts', 'export const b = 2;\n');
    expect(await push()).toMatchObject({ ok: true });
    expect(await answer(...everything('done'))).toMatchObject({ ok: true });
    expect(asked).toEqual([`${API}/pulls/12`, `${API}/pulls/12`]);
    expect(ends).toEqual([]);
  });

  it('it waits for GitHub to answer, and is not over when it does not', async () => {
    let down = true;
    const { push, ends } = await revising({ pull: () => (down ? { status: 502 } : {}) });
    write('b.ts', 'export const b = 2;\n');
    expect(await push()).toMatchObject({ ok: false, output: expect.stringContaining('GitHub answered 502') as string });
    expect(ends).toEqual([]);
    down = false;
    expect(await push()).toMatchObject({ ok: true });
  });
});
