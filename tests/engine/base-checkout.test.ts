import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBaseScriptRunner } from '../../src/engine/base-checkout.js';
import { openTreeWorktree } from '../../src/engine/worktree.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import type { DeclaredScripts } from '../../src/library/script-runner.js';
import { fixtureRepo } from '../helpers/commission-tree.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  while (cleanups.length > 0) cleanups.pop()!();
});

/** A tree forked from `files`, whose own checkout then adds `written`. */
async function treeOver(files: Record<string, string>, written: Record<string, string>, scripts: DeclaredScripts) {
  const { repo, remove } = fixtureRepo(files);
  cleanups.push(remove);
  mkdirSync(join(repo, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(repo, 'node_modules', 'dep', 'index.js'), 'module.exports = "installed";\n');
  const opened = await openTreeWorktree(repo, 'shop', new InMemoryEventStore());
  for (const [path, content] of Object.entries(written)) writeFileSync(join(opened.root, path), content);
  const recorded: string[] = [];
  const atBase = createBaseScriptRunner({
    worktree: { ...opened, repoRoot: repo, goalId: 'shop' },
    declaredScripts: scripts,
    logged: (runner) => ({
      run: (name, ...rest) => {
        recorded.push(name);
        return runner.run(name, ...rest);
      },
    }),
    timeLimitMs: 30_000,
    now: () => Date.now(),
  });
  return { repo, root: opened.root, baseSha: opened.baseSha, atBase, recorded };
}

describe('running a script on the commit a tree started from', () => {
  it('sees the base files, the installed dependencies, and none of the factory’s secrets', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-factory-secret');
    const probe = [
      "const { existsSync } = require('node:fs');",
      "console.log(require('dep'), existsSync('new.txt'), process.env.OPENROUTER_API_KEY, process.cwd());",
      'process.exit(3);',
    ].join('\n');
    const tree = await treeOver({ 'check.cjs': probe }, { 'new.txt': 'x', 'check.cjs': 'process.exit(0)' }, { check: 'check.cjs' });

    const [first, second] = [await tree.atBase('check'), await tree.atBase('check')];
    expect(first?.exitStatus).toBe(3);
    // Paths read as the tree's own, so the output compares with the tree's.
    expect(first?.fullOutput.trim()).toBe(`installed false undefined ${tree.root}`);
    expect(second).toBe(first);
    expect(tree.recorded).toEqual([`check (at base ${tree.baseSha.slice(0, 7)})`]);
    expect(existsSync(`${tree.root}-base`)).toBe(false);
    expect(execFileSync('git', ['-C', tree.repo, 'worktree', 'list'], { encoding: 'utf-8' })).not.toContain('-base');
  });

  it('has nothing to compare with when the script did not exist yet', async () => {
    const scripts = { check: 'check.cjs', test: 'npm-script:test', build: 'make:build' };
    const tree = await treeOver({ 'package.json': '{"scripts":{}}' }, { 'check.cjs': '' }, scripts);
    for (const name of [...Object.keys(scripts), 'undeclared']) expect(await tree.atBase(name)).toBeNull();
    expect(tree.recorded).toEqual([]);
  });
});
