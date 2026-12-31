/**
 * A repo's hooks and git settings can name programs for git to run. None of them
 * runs when it is the factory running git, whatever the repo or a script put there.
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { reapTreeWorktrees } from '../../src/engine/worktree-reaper.js';
import { pushBranchTool } from '../../src/engine/pr-tools.js';
import { collectTree, commitRound, openTreeWorktree, outOfScopeChanges, type TreeWorktree } from '../../src/engine/worktree.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { makeGoal } from './stubs.js';

const HOOKS = [
  'applypatch-msg', 'pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-checkout', 'post-merge',
  'pre-push', 'post-index-change', 'reference-transaction',
];

let base: string;
let clone: string;
let ran: string;
const store = new InMemoryEventStore();
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' }).trim();

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'repo-hooks-'));
  clone = join(base, 'clone');
  ran = join(base, 'ran');
  git(base, 'init', '-q', '--bare', 'remote.git');
  git(base, 'init', '-q', 'clone');
  git(clone, 'config', 'user.email', 'test@example.com');
  git(clone, 'config', 'user.name', 'Test');
  git(clone, 'remote', 'add', 'origin', join(base, 'remote.git'));
  writeFileSync(join(clone, 'README.md'), '# app\n');
  git(clone, 'add', '--all');
  git(clone, 'commit', '-qm', 'base');

  // Every hook says which one it was and fails, and so does the monitor.
  mkdirSync(join(clone, 'hooks'));
  for (const hook of [...HOOKS, 'monitor']) {
    writeFileSync(join(clone, 'hooks', hook), `#!/bin/sh\necho ${hook} >> ${ran}\nexit 1\n`);
    chmodSync(join(clone, 'hooks', hook), 0o755);
  }
  writeFileSync(join(clone, '.git/info/exclude'), 'hooks\n');
  git(clone, 'config', 'core.hooksPath', join(clone, 'hooks'));
  git(clone, 'config', 'core.fsmonitor', join(clone, 'hooks', 'monitor'));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const hooksRun = (): string => (existsSync(ran) ? readFileSync(ran, 'utf-8') : '');

it('opens, builds, pushes, and collects a tree without running one', async () => {
  const worktree: TreeWorktree = { ...(await openTreeWorktree(clone, 'g', store)), repoRoot: clone, goalId: 'g' };
  expect(hooksRun()).toBe('');

  mkdirSync(join(worktree.root, 'src'));
  writeFileSync(join(worktree.root, 'src/a.ts'), 'export const a = 1;\n');
  expect(outOfScopeChanges(worktree.root, ['docs/'])).toEqual(['src/a.ts']);
  expect(commitRound(worktree, 0, 'round', ['src/'])).toMatch(/^[0-9a-f]{40}$/);
  expect(hooksRun()).toBe('');

  writeFileSync(join(worktree.root, 'src/b.ts'), 'export const b = 2;\n');
  const pushed = await pushBranchTool({
    worktreeRoot: worktree.root,
    baseSha: worktree.baseSha,
    branch: worktree.branch,
    treeId: worktree.treeId,
    store,
    gitToken: { repo: null, token: async () => ({ ok: true, token: 'fake' }) },
  }).execute(makeGoal(), {});
  expect(pushed).toMatchObject({ ok: true });
  expect(git(join(base, 'remote.git'), 'show', `${worktree.branch}:src/b.ts`)).toBe('export const b = 2;');
  expect(hooksRun()).toBe('');

  writeFileSync(join(worktree.root, 'src/c.ts'), 'export const c = 3;\n');
  expect((await collectTree(worktree, store)).commits).toHaveLength(1);
  expect(hooksRun()).toBe('');
});

it('cleans up old worktrees without running one', async () => {
  const { root } = await openTreeWorktree(clone, 'old', store);
  await reapTreeWorktrees(clone, store, { now: () => Infinity });
  expect(existsSync(root)).toBe(false);
  expect(hooksRun()).toBe('');
});
