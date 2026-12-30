import { describe, expect, it } from 'vitest';

import { readWorkerConfig, reposToServe } from '../../src/daemon/worker-config.js';

const read = (env: Record<string, string>, slug: string | null = 'acme/widgets') => readWorkerConfig(env, '/srv/checkout', () => slug);

describe('a worker with one checkout', () => {
  it('serves the repos it is given, else the one its checkout came from', () => {
    expect(read({})).toEqual({ kind: 'pinned', repoRoot: '/srv/checkout', repos: ['acme/widgets'] });
    expect(read({}, null)).toMatchObject({ repos: ['checkout'] });
    // Compose passes an unset variable through as an empty one.
    expect(read({ CORELLIA_REPO_ROOT: '/workspace', CORELLIA_WORKER_REPOS: 'a/b, c/d', CORELLIA_WORKSPACE_ROOT: '' })).toEqual({
      kind: 'pinned',
      repoRoot: '/workspace',
      repos: ['a/b', 'c/d'],
    });
  });

  it('will not serve every repo from it', () => {
    expect(() => read({ CORELLIA_WORKER_REPOS: '*' })).toThrow(/needs CORELLIA_WORKSPACE_ROOT/);
    expect(() => read({ CORELLIA_WORKER_REPOS: 'a/b,*', CORELLIA_WORKER_ORGS: '*' })).toThrow(/needs CORELLIA_WORKSPACE_ROOT/);
  });
});

describe('a worker with clones of its own', () => {
  const root = { CORELLIA_WORKSPACE_ROOT: '/var/lib/corellia' };

  it('must be told whose repos may share it', () => {
    expect(() => read(root)).toThrow(/CORELLIA_WORKER_ORGS is needed/);
    expect(() => read({ ...root, CORELLIA_WORKER_REPOS: '*' })).toThrow(/CORELLIA_WORKER_ORGS is needed/);
    expect(read({ ...root, CORELLIA_WORKER_ORGS: 'acme' })).toEqual({
      kind: 'managed',
      root: '/var/lib/corellia',
      serves: { owners: ['acme'], repos: ['*'] },
      limits: { maxClones: 20, minFreeBytes: 5 * 1024 ** 3 },
    });
    expect(read({ ...root, CORELLIA_WORKER_REPOS: 'acme/widgets' })).toMatchObject({ serves: { owners: ['*'], repos: ['acme/widgets'] } });
  });

  it('has no checkout beside them, and limits that are numbers', () => {
    expect(() => read({ ...root, CORELLIA_REPO_ROOT: '/workspace', CORELLIA_WORKER_ORGS: '*' })).toThrow(/both set/);
    expect(() => read({ ...root, CORELLIA_WORKER_ORGS: '*', CORELLIA_WORKSPACE_MAX_CLONES: 'many' })).toThrow(/MAX_CLONES must be a number/);
    expect(() => read({ ...root, CORELLIA_WORKER_ORGS: '*', CORELLIA_WORKSPACE_MIN_FREE_GB: '0' })).toThrow(/MIN_FREE_GB must be a number/);
  });

  it('serves the registered repos that match, whatever their case, and never one that is not registered', () => {
    const registered = ['Acme/Widgets', 'acme/gadgets', 'zeta/widgets'];
    expect(reposToServe({ owners: ['*'], repos: ['*'] }, registered)).toEqual(['*']);
    expect(reposToServe({ owners: ['acme'], repos: ['*'] }, registered)).toEqual(['Acme/Widgets', 'acme/gadgets']);
    expect(reposToServe({ owners: ['*'], repos: ['acme/widgets', 'acme/unknown'] }, registered)).toEqual(['Acme/Widgets']);
    expect(reposToServe({ owners: ['zeta'], repos: ['acme/widgets'] }, registered)).toEqual([]);
  });
});
