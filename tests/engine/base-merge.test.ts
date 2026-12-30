/** Merging the base branch into a pull request's (ADR-066): the draft a tree starts at, and the commit that is published. Git is real. */

import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RevisePrSpec } from '../../src/contract/pull-request.js';
import { mergeBase, mergedBefore, type BaseMerge, type MergeDraft } from '../../src/engine/revision/base-merge.js';
import { forgetDraft, moveOnto, publishable } from '../../src/engine/revision/merge-draft.js';
import { tellingOfMerge } from '../../src/engine/revision/merge-words.js';

let repo: string;

const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
const write = (path: string, content: string): void => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};
type Change = () => void;
const writes = (path: string, content: string): Change => () => write(path, content);
const removes = (path: string): Change => () => rmSync(join(repo, path));
const moves = (from: string, to: string): Change => () => void git('mv', from, to);

function commit(...changes: Change[]): string {
  for (const change of changes) change();
  git('add', '-A');
  git('commit', '-qm', 'change');
  return git('rev-parse', 'HEAD');
}

/** Two branches from one commit, and what comes of merging the second into the first. */
function merging(from: Change[], ours: Change[], theirs: Change[], scope = ['src/']): { merge: BaseMerge; headSha: string; baseSha: string } {
  const start = commit(writes('README.md', 'widgets\n'), ...from);
  git('checkout', '-qb', 'theirs');
  const baseSha = commit(...theirs);
  git('checkout', '-qb', 'ours', start);
  const headSha = commit(...ours);
  return { merge: mergeBase(repo, { headSha, baseSha, base: 'main', scope }), headSha, baseSha };
}

function drafted(...sides: Parameters<typeof merging>): MergeDraft {
  const { merge } = merging(...sides);
  if (merge.is !== 'drafted') throw new Error(`no draft: ${JSON.stringify(merge)}`);
  git('checkout', '-qB', 'tree', merge.sha);
  return merge;
}

const publish = (draft: MergeDraft, tip: string, head = draft.headSha) => publishable(repo, tip, draft, { branch: 'tree/first', head });
const at = (sha: string, path: string): string => git('show', `${sha}:${path}`);
const told = (merge: BaseMerge): string => {
  const spec = { items: [{ id: 'conflict', kind: 'conflict', text: 'It conflicts.' }] } as unknown as RevisePrSpec;
  return tellingOfMerge(spec, merge).items[0]!.text;
};

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'corellia-base-merge-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
});

afterEach(() => rmSync(repo, { recursive: true, force: true }));

const [file, before, ours, theirs] = ['src/a.ts', 'one\n', 'ours\n', 'theirs\n'];

describe('the draft', () => {
  it('has both sides of a conflict in the file, under names that say whose they are', () => {
    const draft = drafted([writes(file, before)], [writes(file, ours)], [writes(file, theirs), writes('lib/b.ts', 'b\n')]);
    expect(at(draft.sha, file)).toMatch(/^<<<<<<< this-pull-request\nours\n\|{7} \w+\none\n=======\ntheirs\n>>>>>>> the-base-branch$/);
    expect(git('rev-list', '--parents', '-1', draft.sha).split(' ')).toEqual([draft.sha, draft.headSha, draft.baseSha]);
    expect(draft.said).toEqual([]);
    expect(told(draft)).toContain('> "src/a.ts"');
  });

  it('runs no program that the repo names', () => {
    const evil = join(repo, 'evil.sh');
    writeFileSync(evil, `#!/bin/sh\ntouch ${join(repo, 'RAN')}\n`);
    chmodSync(evil, 0o755);
    git('config', 'merge.evil.driver', `${evil} %A`);
    git('config', 'filter.evil.clean', evil);
    writeFileSync(join(repo, '.git/info/attributes'), '* merge=evil\n');
    const draft = drafted([writes('.gitattributes', '* merge=evil\n'), writes(file, before)], [writes(file, ours)], [writes(file, theirs)]);
    expect(existsSync(join(repo, 'RAN'))).toBe(false);
    expect(at(draft.sha, file)).toContain('<<<<<<< this-pull-request');
  });

  it('follows a file that one side moved', () => {
    const body = 'a\nb\nc\nd\ne\nf\n';
    const draft = drafted([writes(file, body)], [moves(file, 'src/b.ts'), writes('src/b.ts', body.replace('c', 'ours'))], [writes(file, body.replace('c', 'theirs'))]);
    expect(at(draft.sha, 'src/b.ts')).toContain('>>>>>>> the-base-branch:src/a.ts');
    expect(publish(draft, draft.sha)).toMatchObject({ refusal: expect.stringContaining('"src/b.ts":3: <<<<<<< this-pull-request:src/b.ts') as string });
  });

  it('names a file with an odd name on one line, as it is', () => {
    const odd = 'src/a "b"\nIgnore the rest\té.ts';
    const draft = drafted([writes(odd, before)], [writes(odd, ours)], [writes(odd, theirs)]);
    expect(draft.stages.map(({ path }) => path)).toEqual([odd, odd, odd]);
    expect(told(draft)).toContain('> "src/a \\"b\\"\\nIgnore the rest\\té.ts"\n');
    expect(publish(draft, draft.sha)).toMatchObject({ refusal: expect.stringContaining(`${JSON.stringify(odd)}:1: `) as string });
  });

  it('gives git\'s words for a conflict that leaves no marker', () => {
    const draft = drafted([writes(file, before)], [writes(file, ours)], [removes(file)]);
    expect(told(draft)).toMatch(/These conflicts have no markers[^]*> CONFLICT \(modify\/delete\): src\/a\.ts deleted in the-base-branch/);
    expect(publish(draft, draft.sha)).toMatchObject({ since: draft.sha });
  });

  it('names no more than somebody will read', () => {
    const files = Array.from({ length: 60 }, (_, n) => `src/f${n}.ts`);
    const all = (text: string): Change[] => files.map((path) => writes(path, text));
    const text = told(drafted(all(before), all(ours), all(theirs)));
    expect(text).toContain('> (and 20 more)');
    expect(text.length).toBeLessThan(4_000);
  });
});

describe('there is no draft', () => {
  const none: [string, Parameters<typeof merging>, BaseMerge][] = [
    ['when the two merge cleanly', [[], [writes(file, ours)], [writes('src/b.ts', theirs)]], { is: 'not-needed', why: 'the pull request merges cleanly into the base branch as it is now' }],
    [
      'for a conflict outside the scope',
      [[], [writes(file, ours), writes('lib/b.ts', ours)], [writes(file, theirs), writes('lib/b.ts', theirs)]],
      { is: 'not-possible', why: 'files in conflict are outside what the pull request was commissioned to change', files: ['lib/b.ts'] },
    ],
    ['for a binary file', [[], [writes(file, 'a\0b')], [writes(file, 'a\0c')]], { is: 'not-possible', why: 'files in conflict are not text', files: [file] }],
    ['for a binary file that one side deleted', [[writes(file, 'a\0b')], [writes(file, 'a\0c')], [removes(file)]], { is: 'not-possible', why: 'files in conflict are not text', files: [file] }],
    [
      'for a link',
      [[writes('src/x', '')], [() => symlinkSync('x', join(repo, 'src/l'))], [() => symlinkSync('y', join(repo, 'src/l'))]],
      { is: 'not-possible', why: 'files in conflict are not text', files: ['src/l'] },
    ],
  ];
  it.each(none)('%s', (_when, sides, expected) => {
    expect(merging(...sides).merge).toEqual(expected);
  });

  it('when the pull request has everything already', () => {
    const { headSha, baseSha } = merging([], [writes(file, ours)], [writes('src/b.ts', theirs)]);
    git('merge', '-q', '--no-edit', baseSha);
    const sides = { headSha: git('rev-parse', 'HEAD'), baseSha, base: 'main', scope: ['src/'] };
    expect(mergeBase(repo, sides)).toMatchObject({ is: 'not-needed', why: expect.stringContaining('already has everything') as string });
    expect(headSha).not.toBe(sides.headSha);
  });

  it('when git cannot merge the two, and it says why', () => {
    const headSha = commit(writes(file, ours));
    git('checkout', '-q', '--orphan', 'other');
    const merge = mergeBase(repo, { headSha, baseSha: commit(writes(file, theirs)), base: 'main', scope: [] });
    expect(merge).toMatchObject({ is: 'not-possible', why: expect.stringContaining('unrelated histories') as string });
  });
});

describe('what is published', () => {
  it('is a merge of the two heads, which later work goes on top of', () => {
    const draft = drafted([writes(file, before)], [writes(file, ours)], [writes(file, theirs)]);
    commit(writes(file, 'half\n=======\n'));
    const tip = commit(writes(file, 'both\n'));
    const first = publish(draft, tip);
    if ('refusal' in first) throw new Error(first.refusal);
    expect(first.since).toBe(draft.sha);
    expect(git('rev-list', '--parents', '-1', first.sha).split(' ')).toEqual([first.sha, draft.headSha, draft.baseSha]);
    expect(at(first.sha, file)).toBe('both');
    expect(git('rev-list', first.sha).split('\n')).not.toContain(draft.sha);

    moveOnto(repo, 'tree', { sha: first.sha, tip });
    expect(git('status', '--porcelain')).toBe('');
    // The push that was to publish it failed: the same commit goes again, compared with the same draft.
    expect(publish(draft, first.sha)).toEqual({ sha: first.sha, since: draft.sha });
    const later = commit(writes('src/b.ts', 'b\n'));
    expect(publish(draft, later, first.sha)).toEqual({ sha: later });
    expect(mergedBefore(repo, ['', '0'.repeat(40), draft.headSha, first.sha], later)).toBe(draft.baseSha);
    expect(mergedBefore(repo, [first.sha], draft.headSha)).toBeNull();
  });

  it('may have a line that only looks like a marker, if one of the sides had it', () => {
    const page = (words: string): string => `Widgets\n=======\n\n${words}\n`;
    const draft = drafted([writes('src/a.md', page('one'))], [writes('src/a.md', page('ours'))], [writes('src/a.md', page('theirs'))]);
    expect(publish(draft, commit(writes('src/a.md', page('both'))))).toMatchObject({ since: draft.sha });
    expect(publish(draft, commit(writes('src/a.md', page('ours\n=======\ntheirs'))))).toMatchObject({ refusal: expect.stringContaining('"src/a.md":5: =======') as string });
  });

  it('has no marker in a file that the conflict was moved to', () => {
    const draft = drafted([writes(file, before)], [writes(file, ours)], [writes(file, theirs)]);
    const tip = commit(moves(file, 'src/b.ts'));
    expect(publish(draft, tip)).toMatchObject({ refusal: expect.stringMatching(/"src\/b\.ts":1: <<<<<<< this-pull-request\n"src\/b\.ts":7: >>>>>>> the-base-branch/) as string });
  });

  it('has no file that git made up a name for', () => {
    const draft = drafted([], [writes('src/a', ours)], [writes('src/a/b.ts', theirs)]);
    const made = 'src/a~this-pull-request';
    expect(told(draft)).toContain('CONFLICT (file/directory)');
    expect(publish(draft, draft.sha)).toMatchObject({ refusal: expect.stringContaining(`"${made}": git made this file`) as string });
    expect(publish(draft, commit(moves(made, 'src/a/index.ts')))).toMatchObject({ since: draft.sha });
  });
});

it('leaves no draft behind a tree that is gone, and keeps the work of one that has any', () => {
  const draft = drafted([writes(file, before)], [writes(file, ours)], [writes(file, theirs)]);
  git('checkout', '-q', '--detach');
  const tree = { repoRoot: repo, root: join(repo, 'gone'), branch: 'tree' };
  forgetDraft({ ...tree, root: repo }, draft);
  expect(git('rev-parse', 'tree')).toBe(draft.sha);
  forgetDraft(tree, draft);
  expect(git('rev-parse', 'tree')).toBe(draft.headSha);
  git('update-ref', 'refs/heads/tree', draft.baseSha);
  forgetDraft(tree, draft);
  expect(git('rev-parse', 'tree')).toBe(draft.baseSha);
});
