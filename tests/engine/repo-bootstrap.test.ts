/**
 * The first commit is destructive when aimed wrongly, so most of this suite is
 * refusals: each asserts the target is left exactly as it was found.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordChildEnv } from '../support/child-env.js';
import { bootstrapRepo, FIRST_COMMIT_SHA } from '../../src/engine/repo-bootstrap.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'corellia-bootstrap-')));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf-8', stdio: 'pipe' }).trim();
}

function commitFile(dir: string, name: string): void {
  writeFileSync(join(dir, name), 'x\n');
  git(dir, 'add', name);
  git(dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-m', name);
}

describe('bootstrapRepo — creates', () => {
  it('gives an empty directory a clean repo on main at the fixed first commit', () => {
    const dir = tempDir();
    expect(bootstrapRepo(dir)).toEqual({ created: true });
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(FIRST_COMMIT_SHA);
    expect(git(dir, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(git(dir, 'ls-files')).toBe('.gitignore');
  });

  it('ignores local env files, but not the example, from the first commit', () => {
    const dir = tempDir();
    bootstrapRepo(dir);
    for (const name of ['.env', '.env.local', '.env.example']) writeFileSync(join(dir, name), 'X=1\n');
    expect(git(dir, 'status', '--porcelain')).toBe('?? .env.example');
  });

  it('uses the existing branch of a repo that has no commits', () => {
    const dir = tempDir();
    git(dir, 'init', '--quiet', '--initial-branch=trunk');
    expect(bootstrapRepo(dir)).toEqual({ created: true });
    expect(git(dir, 'rev-parse', 'trunk')).toBe(FIRST_COMMIT_SHA);
  });

  it('leaves the repo able to commit when no git identity is configured', () => {
    const dir = tempDir();
    const home = tempDir();
    const saved = { HOME: process.env['HOME'], XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'] };
    cleanups.push(() => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
    process.env['HOME'] = home;
    process.env['XDG_CONFIG_HOME'] = join(home, 'none');
    bootstrapRepo(dir);
    expect(git(dir, 'config', '--local', 'user.email')).toBe('corellia@localhost');
  });

  it('passes no factory secret, and no GIT_* override, to git', () => {
    const elsewhere = tempDir();
    const seen = recordChildEnv('git', { FRONT_DOOR_TOKEN: 'hunter2-token', GIT_DIR: elsewhere }, cleanups);
    const dir = tempDir();
    bootstrapRepo(dir);
    const env = readFileSync(seen, 'utf-8');
    expect(env).toContain('GIT_AUTHOR_NAME=Corellia');
    expect(env).not.toContain('hunter2-token');
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('is a no-op on its own earlier bootstrap, so a commission can be retried', () => {
    const dir = tempDir();
    bootstrapRepo(dir);
    writeFileSync(join(dir, 'notes.txt'), 'kept\n');
    expect(bootstrapRepo(dir)).toEqual({ created: false });
    expect(readdirSync(dir).sort()).toEqual(['.git', '.gitignore', 'notes.txt']);
  });
});

describe('bootstrapRepo — refuses', () => {
  it('a path that does not exist, without creating it', () => {
    const missing = join(tempDir(), 'typo');
    expect(() => bootstrapRepo(missing)).toThrow(/does not exist/);
    expect(existsSync(missing)).toBe(false);
  });

  it('a file', () => {
    const file = join(tempDir(), 'file');
    writeFileSync(file, 'x');
    expect(() => bootstrapRepo(file)).toThrow(/not a directory/);
  });

  it('a directory with anything in it, naming what is there', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'thesis.docx'), 'x');
    expect(() => bootstrapRepo(dir)).toThrow(/not empty \(thesis\.docx\)/);
    expect(readdirSync(dir)).toEqual(['thesis.docx']);
  });

  it('an empty directory inside another repo', () => {
    const outer = tempDir();
    git(outer, 'init', '--quiet');
    const inner = join(outer, 'packages', 'new');
    mkdirSync(inner, { recursive: true });
    expect(() => bootstrapRepo(inner)).toThrow(/inside another git repository/);
    expect(readdirSync(inner)).toEqual([]);
  });

  it('a repo that already has commits', () => {
    const dir = tempDir();
    git(dir, 'init', '--quiet');
    commitFile(dir, 'a.txt');
    const head = git(dir, 'rev-parse', 'HEAD');
    expect(() => bootstrapRepo(dir)).toThrow(/already has commits/);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('a repo whose commits are on another branch', () => {
    const dir = tempDir();
    git(dir, 'init', '--quiet', '--initial-branch=main');
    commitFile(dir, 'a.txt');
    git(dir, 'checkout', '--quiet', '--orphan', 'blank');
    git(dir, 'rm', '-rfq', '.');
    expect(() => bootstrapRepo(dir)).toThrow(/other branches or tags/);
  });

  it('a commit-less repo with files or staged work', () => {
    const dir = tempDir();
    git(dir, 'init', '--quiet');
    writeFileSync(join(dir, 'a.txt'), 'x');
    expect(() => bootstrapRepo(dir)).toThrow(/not empty/);
    git(dir, 'add', 'a.txt');
    rmSync(join(dir, 'a.txt'));
    expect(() => bootstrapRepo(dir)).toThrow(/staged files/);
  });

  it('a linked worktree', () => {
    const main = tempDir();
    git(main, 'init', '--quiet');
    commitFile(main, 'a.txt');
    const linked = join(tempDir(), 'linked');
    git(main, 'worktree', 'add', '--quiet', '--detach', linked);
    expect(() => bootstrapRepo(linked)).toThrow(/linked worktree or submodule/);
  });

  it('a repo in a different object format, before moving any ref', () => {
    const dir = tempDir();
    git(dir, 'init', '--quiet', '--object-format=sha256');
    expect(() => bootstrapRepo(dir)).toThrow(/sha1 object format/);
    expect(git(dir, 'for-each-ref')).toBe('');
  });
});
