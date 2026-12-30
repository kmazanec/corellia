import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import type { FactoryEvent } from '../../src/contract/events.js';
import { parseFactoryEvent } from '../../src/contract/event-parser.js';
import { commitRead, coverageKnowledge, filedArtifacts, filedRegionFacts } from '../../src/engine/filed-knowledge.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';

const REPO = 'acme/widgets';
let root: string;
let store: InMemoryEventStore;
const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();

/** Write files and commit them. Returns the commit. */
function commit(files: Record<string, string>): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  git('add', '-A');
  git('commit', '-qm', 'change');
  return git('rev-parse', 'HEAD');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'corellia-filed-'));
  store = new InMemoryEventStore();
  git('init', '-q', '-b', 'main');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const mapped = (over: { repo?: string; repoRoot?: string; summary?: string }): FactoryEvent => ({
  type: 'knowledge-written',
  at: 1,
  goalId: 'g',
  artifact: { repoRoot: '/elsewhere', category: 'architecture', generatedAtSha: 'a1', confidence: 'high', status: 'provisional', pointers: [], summary: 'S', ...over },
});
const dived = (sha: string, over: { repo?: string } = { repo: REPO }): FactoryEvent => ({
  type: 'knowledge-facts-written',
  at: 1,
  goalId: 'g',
  facts: { repoRoot: '/elsewhere', region: 'src/a', generatedAtSha: sha, facts: [{ claim: 'c', anchors: [{ path: 'lib/x.ts', line: 1 }], sha, confidence: 'high' }], ...over },
});

it('finds the latest map of a repo wherever it was made, and none of another\'s', async () => {
  for (const event of [mapped({ repo: REPO, summary: 'old' }), mapped({ repo: 'globex/widgets', summary: 'theirs' }), mapped({ repo: REPO, repoRoot: '/another/clone', summary: 'new' })]) {
    await store.append(event);
  }
  expect((await filedArtifacts(store, REPO)).map((a) => a.summary)).toEqual(['new']);
});

it('reads a log that names only a path, and serves that knowledge to nobody', async () => {
  commit({ 'src/a/index.ts': '1' });
  const old = [mapped({ repoRoot: root }), dived(git('rev-parse', 'HEAD'), {})];
  for (const event of old) {
    expect(parseFactoryEvent(JSON.parse(JSON.stringify(event)))).toEqual(event);
    await store.append(event);
  }
  for (const repo of [REPO, root]) expect(await coverageKnowledge(store, repo, root)).toMatchObject({ artifacts: [], regionFacts: [] });
});

it('holds a dive good until its region, or a file it cites, changes', async () => {
  const sha = commit({ 'src/a/index.ts': '1', 'src/b.ts': '1', 'lib/x.ts': '1' });
  await store.append(dived(sha));
  const unchanged = async () => (await filedRegionFacts(store, REPO, root)).map((facts) => facts.unchanged);

  expect(await unchanged()).toEqual([true]);
  commit({ 'src/b.ts': '2' });
  expect(await unchanged()).toEqual([true]);
  commit({ 'lib/x.ts': '2' });
  expect(await unchanged()).toEqual([false]);
});

it.each(['0123456789abcdef0123456789abcdef01234567', 'call_CKY8xYOKTI7MGgyJvAGq4PNE', '--output=/tmp/x'])(
  'takes a dive at %s, which this checkout has no commit for, as out of date',
  async (sha) => {
    commit({ 'src/a/index.ts': '1' });
    await store.append(dived(sha));
    expect(await filedRegionFacts(store, REPO, root)).toMatchObject([{ unchanged: false }]);
  },
);

it('names a commit for what was read only when nothing read has changed since it', () => {
  const sha = commit({ 'src/a/index.ts': '1', 'lib/x.ts': '1' });
  expect(commitRead(root, [''])).toBe(sha);

  git('mv', 'src/a/index.ts', 'lib/y.ts');
  expect(commitRead(root, ['src/a'])).toBe(`${sha}+uncommitted`);
  expect(commitRead(root, ['lib/x.ts'])).toBe(sha);
  writeFileSync(join(root, 'lib', 'é new.ts'), '');
  expect(commitRead(root, ['lib/é new.ts'])).toBe(`${sha}+uncommitted`);
  expect(commitRead(root, [''])).toBe(`${sha}+uncommitted`);
});

it('checks a dive against the commit the work starts from, when that is not where the checkout is', async () => {
  const sha = commit({ 'src/a/index.ts': '1', 'lib/x.ts': '1' });
  await store.append(dived(sha));
  git('checkout', '-qb', 'tree/open');
  const head = commit({ 'src/a/index.ts': '2' });
  git('checkout', '-q', 'main');
  expect((await filedRegionFacts(store, REPO, root)).map((f) => f.unchanged)).toEqual([true]);
  expect(await coverageKnowledge(store, REPO, root, head)).toMatchObject({ headSha: head, regionFacts: [{ unchanged: false }] });
});
