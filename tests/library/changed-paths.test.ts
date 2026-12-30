/**
 * The names git gives for what a tree changed: every one of them, spelled as
 * they are on disk, or an error.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pathsChangedSince, uncommittedPaths } from '../../src/library/changed-paths.js';

let root: string;
let base: string;
const git = (...args: string[]): string => execFileSync('git', ['-C', root, ...args], { encoding: 'utf-8' }).trim();

function put(path: string, content = 'x\n'): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'changed-paths-'));
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  put('lib/kept.ts', 'export const kept = true;\n');
  git('add', '--all');
  git('commit', '-qm', 'base');
  base = git('rev-parse', 'HEAD');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('changed paths', () => {
  it('are spelled as they are on disk, whatever git would quote or split', () => {
    const names = ['src/é.ts', 'src/a "b".ts', 'src/tab\there.ts', 'src/new\nline.ts', ' lead.ts'];
    for (const name of names) put(name);
    expect(uncommittedPaths(root).sort()).toEqual([...names].sort());
    git('add', '--all');
    git('commit', '-qm', 'work');
    expect(uncommittedPaths(root)).toEqual([]);
    expect(pathsChangedSince(root, base).sort()).toEqual([...names].sort());
  });

  it('are all there when their names alone pass a megabyte', () => {
    const long = `${'d'.repeat(200)}/${'e'.repeat(200)}/${'f'.repeat(200)}`;
    const count = 2_000;
    for (let i = 0; i < count; i++) put(`${long}/${i}.txt`);
    expect(pathsChangedSince(root, base)).toHaveLength(count);
  });

  it('name both ends of a move, so nothing leaves a directory unnoticed', () => {
    mkdirSync(join(root, 'src'));
    renameSync(join(root, 'lib/kept.ts'), join(root, 'src/kept.ts'));
    git('add', '--all');
    expect(uncommittedPaths(root).sort()).toEqual(['lib/kept.ts', 'src/kept.ts']);
    git('commit', '-qm', 'move');
    expect(pathsChangedSince(root, base).sort()).toEqual(['lib/kept.ts', 'src/kept.ts']);
  });

  it('are an error, not an empty list, when git fails', () => {
    expect(() => pathsChangedSince(root, 'f'.repeat(40))).toThrow(/git/);
    rmSync(join(root, '.git'), { recursive: true });
    expect(() => uncommittedPaths(root)).toThrow(/git/);
  });

  it('are known in a repo that has no commit yet', () => {
    rmSync(join(root, '.git'), { recursive: true });
    git('init', '-q');
    put('staged.ts');
    git('add', 'staged.ts');
    expect(uncommittedPaths(root).sort()).toEqual(['lib/kept.ts', 'staged.ts']);
  });
});
