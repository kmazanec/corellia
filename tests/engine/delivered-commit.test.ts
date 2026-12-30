/**
 * What leaves the worktree is what was checked. Each case puts a secret value
 * somewhere a push would carry it and a check of the files alone would miss it,
 * against a real remote.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EventStore } from '../../src/contract/events.js';
import type { ToolImpl } from '../../src/contract/tool.js';
import { pushBranchTool } from '../../src/engine/pr-tools.js';
import { reviewablePr } from '../../src/engine/reviewable-pr.js';
import { applyRootEmissionGate } from '../../src/engine/root-emission-gate.js';
import { openTreeWorktree, type TreeWorktree } from '../../src/engine/worktree.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { buildRegistry, leafTypeDef, makeGoal, textArtifact } from './stubs.js';

// Built from parts, so this file does not carry a real-shaped token itself.
const TOKEN = ['ghp', 'q7VdRzM2xKp9TbW4sLc8NfJh3GyU6eXa1BoZ'].join('_');

let base: string;
let remote: string;
let tree: TreeWorktree;
let store: InMemoryEventStore;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf-8', stdio: 'pipe' }).trim();

function put(path: string, content: string): void {
  mkdirSync(dirname(join(tree.root, path)), { recursive: true });
  writeFileSync(join(tree.root, path), content);
}

function commit(message: string): string {
  git(tree.root, 'add', '--all');
  git(tree.root, 'commit', '--allow-empty', '-qm', message);
  return git(tree.root, 'rev-parse', 'HEAD');
}

function push() {
  return pushBranchTool({
    worktreeRoot: tree.root,
    baseSha: tree.baseSha,
    branch: tree.branch,
    treeId: tree.treeId,
    store,
    gitToken: { repo: null, token: async () => ({ ok: true, token: 'fake' }) },
  }).execute(makeGoal(), {});
}

const onRemote = (): string => git(remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/tree/');

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'delivered-commit-'));
  remote = join(base, 'remote.git');
  const clone = join(base, 'clone');
  git(base, 'init', '-q', '--bare', 'remote.git');
  git(base, 'init', '-q', '-b', 'main', 'clone');
  git(clone, 'config', 'user.email', 'test@example.com');
  git(clone, 'config', 'user.name', 'Test');
  git(clone, 'remote', 'add', 'origin', remote);
  writeFileSync(join(clone, 'README.md'), '# app\n');
  git(clone, 'add', '--all');
  git(clone, 'commit', '-qm', 'base');
  git(clone, 'push', '-q', 'origin', 'main');
  store = new InMemoryEventStore();
  tree = { ...(await openTreeWorktree(clone, 'g', store)), repoRoot: clone, goalId: 'g' };
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('a push', () => {
  async function expectRefused(expected: string): Promise<void> {
    const result = await push();
    expect(result).toMatchObject({ ok: false });
    expect(result.output).toContain(expected);
    expect(result.output).not.toContain(TOKEN);
    expect(onRemote()).toBe('');
  }

  it('refuses a secret in a commit message', async () => {
    put('src/a.ts', 'export const a = 1;\n');
    const sha = commit(`feat: add a\n\nTested with ${TOKEN}`);
    await expectRefused(`commit message:3: `);
    expect((await push()).output).toContain(sha.slice(0, 8));
  });

  it('refuses a secret in a file that a NUL makes look binary', async () => {
    put('src/data.ts', `\0export const t = '${TOKEN}';\n`);
    await expectRefused('src/data.ts:1');
  });

  it('refuses a secret written as two-byte text', async () => {
    writeFileSync(join(tree.root, 'settings.ini'), Buffer.from(`token=${TOKEN}\r\n`, 'utf16le'));
    await expectRefused('settings.ini:1');
  });

  it('refuses a secret that only a merge commit adds, and lets a clean merge through', async () => {
    git(tree.root, 'checkout', '-qb', 'side');
    put('src/side.ts', 'export const side = 1;\n');
    commit('side');
    git(tree.root, 'checkout', '-q', tree.branch);
    put('src/a.ts', 'export const a = 1;\n');
    commit('a');
    git(tree.root, 'merge', '-q', '--no-ff', '--no-commit', 'side');
    const clean = commit('merge');
    expect(await push()).toMatchObject({ ok: true });
    expect(git(remote, 'rev-parse', tree.branch)).toBe(clean);

    put('src/evil.ts', `export const t = '${TOKEN}';\n`);
    git(tree.root, 'add', '--all');
    git(tree.root, 'commit', '-q', '--amend', '--no-edit');
    const result = await push();
    expect(result.output).toContain('src/evil.ts:1');
    expect(git(remote, 'rev-parse', tree.branch)).toBe(clean);
  });

  it('refuses a worktree that has something else checked out than the branch it would send', async () => {
    put('src/a.ts', `export const t = '${TOKEN}';\n`);
    commit('leak');
    git(tree.root, 'checkout', '-q', '--detach', tree.baseSha);
    await expectRefused('checked out instead of its own branch');
    git(tree.root, 'checkout', '-qb', 'elsewhere');
    await expectRefused('"elsewhere"');
  });

  it('reads the commit it would send, not one a replacement ref shows in its place', async () => {
    put('src/a.ts', `export const t = '${TOKEN}';\n`);
    const leak = commit('leak');
    git(tree.root, 'replace', leak, tree.baseSha);
    await expectRefused('src/a.ts:1');
  });

  it('sends the commit it checked, even when the branch moves while it checks', async () => {
    put('src/a.ts', 'export const a = 1;\n');
    const checked = commit('a');
    const moving: ToolImpl = pushBranchTool({
      worktreeRoot: tree.root,
      baseSha: tree.baseSha,
      branch: tree.branch,
      treeId: tree.treeId,
      // The log is read between the secret gate and the push, to learn which files are downloads.
      store: {
        append: (event) => store.append(event),
        list: async (filter) => {
          put('src/late.ts', `export const t = '${TOKEN}';\n`);
          commit('late');
          return store.list(filter);
        },
      } as EventStore,
      gitToken: { repo: null, token: async () => ({ ok: true, token: 'fake' }) },
    });
    expect(await moving.execute(makeGoal(), {})).toMatchObject({ ok: true });
    expect(git(tree.root, 'rev-parse', 'HEAD')).not.toBe(checked);
    expect(git(remote, 'rev-parse', tree.branch)).toBe(checked);
    expect(await store.list({ type: 'branch-pushed' })).toMatchObject([{ sha: checked }]);
  });
});

it('a pull request lists the files of the commit that was pushed', async () => {
  put('src/pushed.ts', 'export const pushed = 1;\n');
  expect(await push()).toMatchObject({ ok: true });
  put('src/later.ts', 'export const later = 1;\n');
  commit('later');

  let body = '';
  const openPr: ToolImpl = {
    def: { name: 'open_pr', description: '', parameters: {} },
    async execute(_goal, args) {
      body = String(args['body']);
      return { ok: true, output: '' };
    },
  };
  await reviewablePr(openPr, { worktree: tree, rootGoalId: 'g', repoSlug: 'acme/widgets', store }).execute(makeGoal(), { title: 't', body: 'b' });
  expect(body).toContain('src/pushed.ts');
  expect(body).not.toContain('src/later.ts');
});

it('a tree is not collected from a worktree that is off its branch', async () => {
  put('src/a.ts', 'export const a = 1;\n');
  git(tree.root, 'checkout', '-q', '--detach');
  const gated = await applyRootEmissionGate({
    goal: makeGoal({ type: 'implement', scope: ['src/'] }),
    report: { artifact: textArtifact('done'), proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: [], learned: '' },
    worktree: tree,
    registry: buildRegistry([leafTypeDef({ name: 'implement', kind: 'make' })]),
    store,
    now: () => 1,
  });
  expect(gated.blockers[0]).toContain('checked out instead of its own branch');
});
