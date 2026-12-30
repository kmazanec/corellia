import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { knowledgeKey, remoteName, repoKey } from '../../src/memory/repo-key.js';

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

  it('files knowledge under the hosted name, and tells apart directories that only share one', () => {
    const git = (at: string, ...args: string[]) =>
      execFileSync('git', ['-C', at, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { stdio: 'pipe' });
    const repoAt = (parent: string, message: string): string => {
      const repo = join(parent, 'widgets');
      execFileSync('git', ['init', '-q', repo]);
      git(repo, 'commit', '-q', '--allow-empty', '-m', message);
      return repo;
    };
    const ours = repoAt(temp(), 'ours');
    const theirs = repoAt(temp(), 'theirs');
    const clone = join(temp(), 'widgets');
    execFileSync('git', ['clone', '-q', ours, clone], { stdio: 'pipe' });

    expect(repoKey(ours)).toBe(repoKey(theirs));
    expect(knowledgeKey(ours)).toMatch(/^widgets#[0-9a-f]{12}$/);
    expect(knowledgeKey(ours)).not.toBe(knowledgeKey(theirs));
    expect(knowledgeKey(clone)).toBe(knowledgeKey(ours));

    const hosted = repoAt(temp(), 'hosted');
    git(hosted, 'remote', 'add', 'origin', 'git@github.com:Acme/Widgets.git');
    expect(knowledgeKey(hosted)).toBe('acme/widgets');
    const plain = temp();
    expect(knowledgeKey(plain)).toBe(plain);
  });
});
