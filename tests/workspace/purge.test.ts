/** What a repo's removal takes from a worker's disk, and what it can never reach. */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CloneSource } from '../../src/workspace/managed-clone.js';
import { ManagedWorkspaces } from '../../src/workspace/managed-workspaces.js';
import { startGitHost, type GitHost } from './git-host.js';

const WIDGETS: CloneSource = { repo: 'acme/widgets', repoId: '42', defaultBranch: 'main', token: null };
const GADGETS: CloneSource = { repo: 'acme/gadgets', repoId: '43', defaultBranch: 'main', token: null };

let dir: string;
let root: string;
let host: GitHost;
let lines: string[];
let workspaces: ManagedWorkspaces;
let savedConfig: string | undefined;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'corellia-purge-'));
  root = join(dir, 'root');
  host = await startGitHost(dir);
  for (const { repo } of [WIDGETS, GADGETS]) host.commit(repo, { 'README.md': 'one\n', '.gitignore': '.corellia/\n' });
  savedConfig = process.env['GIT_CONFIG_GLOBAL'];
  process.env['GIT_CONFIG_GLOBAL'] = host.configPath;
  lines = [];
  workspaces = new ManagedWorkspaces({ root, limits: { maxClones: 10, minFreeBytes: 1 }, log: (line) => lines.push(line) });
});

afterEach(async () => {
  if (savedConfig === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
  else process.env['GIT_CONFIG_GLOBAL'] = savedConfig;
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const at = (...path: string[]): string => join(root, 'repos', ...path);

async function visit(source: CloneSource): Promise<string> {
  const { repoRoot, release } = await workspaces.open('job-1', source);
  await release();
  return repoRoot;
}

/** A pass that finds these removals on record. Resolves to the repos it asked about. */
async function purge(removals: Record<string, number>): Promise<string[]> {
  let asked: string[] = [];
  await workspaces.purgeRemoved(async (repoIds) => {
    asked = [...repoIds].sort();
    return new Map(Object.entries(removals));
  });
  return asked;
}

describe('a pass over the workspace after a repo was removed', () => {
  it('deletes its clones under every name it had, unfinished work included, and no other', async () => {
    const clone = await visit(WIDGETS);
    git(clone, 'worktree', 'add', '-q', '-b', 'tree/parked', join('.corellia', 'worktrees', 'parked'));
    mkdirSync(at('acme', 'widgets@42', '1.damaged-1700000000000', '.git'), { recursive: true });
    mkdirSync(at('acme', 'widgets@42', '2.incoming-dead'));
    host.commit('initech/gizmos', { 'README.md': 'renamed and moved\n' });
    const renamed = await visit({ ...WIDGETS, repo: 'initech/gizmos' });
    const other = await visit(GADGETS);
    const successor = await visit({ ...WIDGETS, repoId: '99' });

    expect(await purge({ 42: 1 })).toEqual(['42', '43', '99']);
    for (const gone of [clone, renamed]) expect(existsSync(join(gone, '..')), gone).toBe(false);
    for (const kept of [other, successor]) expect(git(kept, 'status', '--porcelain'), kept).toBe('');
    expect(lines).toContain(`deleted ${clone}, whose repo was removed, with the unfinished work in it`);
    expect(lines).toContain(`deleted ${renamed}, whose repo was removed`);
  });

  it('leaves a clone a job is in, and takes it once the job has let go', async () => {
    const idle = await workspaces.open('job-1', WIDGETS);
    const busy = await workspaces.open('job-2', WIDGETS);
    await idle.release();
    await purge({ 42: 1 });
    expect(existsSync(idle.repoRoot)).toBe(false);
    expect(git(busy.repoRoot, 'status', '--porcelain')).toBe('');
    // The lock still holds: nobody else may take the clone, or be given its place.
    await purge({ 42: 1 });
    expect(existsSync(busy.repoRoot)).toBe(true);
    await busy.release();
    await purge({ 42: 1 });
    expect(existsSync(at('acme', 'widgets@42'))).toBe(false);
  });

  it('never takes a clone made after the repo was registered again', async () => {
    const before = await visit(WIDGETS);
    const after = await visit({ ...WIDGETS, removals: 1 });
    expect(after).not.toBe(before);
    for (let pass = 0; pass < 2; pass++) await purge({ 42: 1 });
    expect(existsSync(before)).toBe(false);
    expect(git(after, 'status', '--porcelain')).toBe('');
    expect(await visit({ ...WIDGETS, removals: 1 })).toBe(after);
    await purge({ 42: 2 });
    expect(existsSync(after)).toBe(false);
  });

  it('deletes nothing when no removal is on record or the record cannot be read', async () => {
    const clones = [await visit(WIDGETS), await visit({ ...GADGETS, repoId: null })];
    await purge({});
    await purge({ 43: 1 });
    await expect(workspaces.purgeRemoved(() => Promise.reject(new Error('the database is away')))).rejects.toThrow('the database is away');
    for (const clone of clones) expect(git(clone, 'status', '--porcelain')).toBe('');
  });

  it('can be made by several workers on one root at once', async () => {
    const clone = await visit(WIDGETS);
    await Promise.all([purge({ 42: 1 }), purge({ 42: 1 }), purge({ 42: 1 })]);
    await purge({ 42: 1 });
    expect(existsSync(join(clone, '..'))).toBe(false);
    expect(lines.filter((line) => line.startsWith('could not'))).toEqual([]);
  });
});

describe('a pass over a workspace with something in it the workspace did not make', () => {
  let outside: string;
  const isWhole = () => expect(readFileSync(join(outside, '1', 'precious.txt'), 'utf8')).toBe('mine\n');

  beforeEach(() => {
    outside = join(dir, 'outside');
    mkdirSync(join(outside, '1'), { recursive: true });
    writeFileSync(join(outside, '1', 'precious.txt'), 'mine\n');
  });

  it.each([
    ['the repo', ['acme', 'widgets@42']],
    ['a clone', ['acme', 'widgets@42', '1']],
  ])('does not follow, or take away, a link in the place of %s', async (_what, path) => {
    mkdirSync(at(...path, '..'), { recursive: true });
    symlinkSync(path.length === 3 ? join(outside, '1') : outside, at(...path));
    await purge({ 42: 1 });
    isWhole();
    expect(readdirSync(at(...path)).length).toBeGreaterThan(0);
  });

  it.each([
    ['every repo', []],
    ['an owner', ['acme']],
  ])('does not delete through a link in the place of %s', async (_what, path) => {
    const clone = await visit(WIDGETS);
    renameSync(at(...path), join(dir, 'moved'));
    symlinkSync(join(dir, 'moved'), at(...path));
    await purge({ 42: 1 });
    expect(git(clone, 'status', '--porcelain')).toBe('');
  });

  it('unlinks what a clone links to without touching it', async () => {
    const clone = await visit(WIDGETS);
    symlinkSync(outside, join(clone, 'node_modules'));
    await purge({ 42: 1 });
    expect(existsSync(clone)).toBe(false);
    isWhole();
  });

  it('leaves files and directories with names of their own', async () => {
    const clone = await visit(WIDGETS);
    writeFileSync(at('acme', 'widgets@42', 'notes.txt'), 'mine\n');
    for (const name of ['backup', '1.old']) mkdirSync(at('acme', 'widgets@42', name));
    for (const name of ['widgets', 'widgets@42.bak', 'widgets@42-0', 'widgets@x42']) mkdirSync(at('acme', name, '1'), { recursive: true });
    await purge({ 42: 5 });
    expect(existsSync(clone)).toBe(false);
    expect(readdirSync(at('acme', 'widgets@42')).sort()).toEqual(['1.old', 'backup', 'notes.txt']);
    expect(readdirSync(at('acme')).sort()).toEqual(['widgets', 'widgets@42', 'widgets@42-0', 'widgets@42.bak', 'widgets@x42']);
  });
});
