import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { remoteName, repoKey } from '../../src/memory/repo-key.js';

describe('remoteName', () => {
  it.each([
    ['https://github.com/Acme/App.git', 'acme/app'],
    ['git@github.com:acme/app.git', 'acme/app'],
    ['ssh://git@example.com:2222/group/sub/app', 'sub/app'],
    ['/srv/mirrors/app.git', undefined],
  ])('%s → %s', (remote, expected) => {
    expect(remoteName(remote)).toBe(expected);
  });

  it('carries no credential out of a remote URL', () => {
    expect(remoteName('https://someone:not-a-real-token@github.com/acme/app.git')).toBe('acme/app');
  });
});

describe('repoKey', () => {
  const dirs: string[] = [];
  const temp = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'corellia-repo-key-'));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('names a repo with no remote by its directory, and a plain directory not at all', () => {
    const repo = temp();
    execFileSync('git', ['init', '-q', repo]);
    expect(repoKey(repo)).toBe(basename(repo));
    expect(repoKey(temp())).toBeUndefined();
    expect(repoKey(undefined)).toBeUndefined();
  });
});
