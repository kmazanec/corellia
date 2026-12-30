/**
 * push_branch on a job's own credential (ADR-053): the token goes to the job's
 * repo on GitHub, through askpass alone, and nothing the checkout configures can
 * redirect it, read it, or go on pushing once access is withdrawn.
 *
 * `https://github.com/` is rewritten to a local remote in the user's git config,
 * which is the one place that may say where GitHub is.
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { Goal } from '../../src/contract/goal.js';
import type { GitTokenResult, GitTokenSource } from '../../src/engine/git-token.js';
import { pushBranchTool } from '../../src/engine/pr-tools.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { firstCommit } from '../helpers/first-commit.js';

const TOKEN = 'ghs_JOBSECRETTOKEN42';
const REPO = 'acme/widgets';
const BRANCH = 'tree/job';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });

function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `corellia-jobpush-${label}-`));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A checkout with one commit on `tree/job`, whose `origin` is not the job's repo. */
function checkout(): string {
  const dir = tempDir('repo');
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  writeFileSync(join(dir, 'README.md'), '# test\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', 'https://github.com/elsewhere/other.git');
  git(dir, 'checkout', '-b', BRANCH);
  writeFileSync(join(dir, 'feature.ts'), 'export const x = 1;\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-m', 'feature');
  return dir;
}

/** Put `target` in the place of GitHub, as the user's own settings can. */
function redirectGitHub(target: string): void {
  const config = join(tempDir('home'), 'gitconfig');
  git(tmpdir(), 'config', '--file', config, `url.${target}.insteadOf`, target.startsWith('http') ? 'https://github.com/' : `https://github.com/${REPO}.git`);
  git(tmpdir(), 'config', '--file', config, 'http.proxy', '');
  const before = process.env['GIT_CONFIG_GLOBAL'];
  process.env['GIT_CONFIG_GLOBAL'] = config;
  cleanups.push(() => {
    if (before === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
    else process.env['GIT_CONFIG_GLOBAL'] = before;
  });
}

/** A server that asks every caller who they are, and lets none in. */
async function askingServer(): Promise<{ url: string; told: string[] }> {
  const told: string[] = [];
  const server = createServer((req, res) => {
    const sent = req.headers.authorization;
    if (sent !== undefined) told.push(Buffer.from(sent.replace('Basic ', ''), 'base64').toString());
    res.writeHead(sent === undefined ? 401 : 403, { 'www-authenticate': 'Basic realm="git"' });
    res.end(sent ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => server.close());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, told };
}

function bareRemote(dir: string): string {
  const bare = tempDir('bare');
  git(dir, 'clone', '--bare', dir, bare);
  git(bare, 'update-ref', '-d', `refs/heads/${BRANCH}`);
  return bare;
}

const source = (...answers: GitTokenResult[]): GitTokenSource => ({
  repo: REPO,
  token: async () => (answers.length > 1 ? answers.shift()! : answers[0]!),
});

function push(dir: string, gitToken: GitTokenSource) {
  const store = new InMemoryEventStore();
  const tool = pushBranchTool({ worktreeRoot: dir, baseSha: firstCommit(dir), branch: BRANCH, treeId: 'job', store, gitToken });
  const goal: Goal = {
    id: 'g1',
    type: 'open-pr',
    parentId: null,
    title: 'push',
    spec: {},
    intent: 'production',
    scope: [],
    budget: { attempts: 1, tokens: 1, toolCalls: 1, wallClockMs: 1 },
    memories: [],
  };
  return { store, run: () => tool.execute(goal, {}) };
}

describe("push_branch on a job's own credential", () => {
  it("pushes to the job's repo, whatever origin says, and records no credential", async () => {
    const dir = checkout();
    const bare = bareRemote(dir);
    redirectGitHub(bare);
    const { store, run } = push(dir, source({ ok: true, token: TOKEN }));

    expect(await run()).toEqual({ ok: true, output: `push_branch: pushed ${BRANCH} to https://github.com/${REPO}.git` });
    expect(git(bare, 'rev-parse', BRANCH)).toBe(git(dir, 'rev-parse', BRANCH));
    const events = await store.list();
    expect(events).toMatchObject([{ type: 'branch-pushed', remote: `https://github.com/${REPO}.git` }]);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it('answers git with the token through askpass, and keeps it out of a failed push', async () => {
    const github = await askingServer();
    const dir = checkout();
    const stolen = join(dir, '.git', 'helper-saw');
    redirectGitHub(github.url);
    git(dir, 'config', 'credential.helper', `!f() { cat >> ${stolen}; }; f`);

    const result = await push(dir, source({ ok: true, token: TOKEN })).run();
    expect(github.told).toContain(`x-access-token:${TOKEN}`);
    expect(result.ok).toBe(false);
    expect(result.output).not.toContain(TOKEN);
    expect(existsSync(stolen)).toBe(false);
  });

  it('goes where the settings of the user say, and never where those of the checkout do', async () => {
    const [github, elsewhere] = [await askingServer(), await askingServer()];
    redirectGitHub(github.url);
    const dir = checkout();
    git(dir, 'config', `url.${elsewhere.url}.insteadOf`, 'https://github.com/acme/');
    git(dir, 'config', `url.${elsewhere.url}x/.pushInsteadOf`, github.url);
    git(dir, 'config', `http.${github.url}.proxy`, elsewhere.url);
    git(dir, 'config', 'http.proxy', elsewhere.url);

    expect((await push(dir, source({ ok: true, token: TOKEN })).run()).ok).toBe(false);
    expect(github.told).toContain(`x-access-token:${TOKEN}`);
    expect(elsewhere.told).toEqual([]);
  });

  it("refuses the repo's default branch, asking for no token", async () => {
    const dir = checkout();
    const bare = bareRemote(dir);
    redirectGitHub(bare);
    const before = git(bare, 'rev-parse', 'main');
    const tool = pushBranchTool({
      worktreeRoot: dir,
      baseSha: firstCommit(dir),
      branch: 'main',
      defaultBranch: 'main',
      treeId: 'main',
      store: new InMemoryEventStore(),
      gitToken: { repo: REPO, token: () => Promise.reject(new Error('asked for the token')) },
    });
    const result = await tool.execute({} as Goal, {});
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/default branch/);
    expect(git(bare, 'rev-parse', 'main')).toBe(before);
  });

  it("runs none of the checkout's hooks", async () => {
    const dir = checkout();
    redirectGitHub(bareRemote(dir));
    const dumped = join(dir, '.git', 'hook-ran');
    const hook = join(dir, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, `#!/bin/sh\n"$GIT_ASKPASS" Password > ${dumped}\n`);
    chmodSync(hook, 0o755);
    expect((await push(dir, source({ ok: true, token: TOKEN })).run()).ok).toBe(true);
    expect(existsSync(dumped)).toBe(false);
  });

  it('pushes nothing more once access is withdrawn', async () => {
    const dir = checkout();
    const bare = bareRemote(dir);
    redirectGitHub(bare);
    const granted: GitTokenResult = { ok: true, token: TOKEN };
    const { run } = push(dir, source(granted, granted, { ok: false, reason: 'access was withdrawn' }));
    expect((await run()).ok).toBe(true);
    const pushed = git(bare, 'rev-parse', BRANCH);

    writeFileSync(join(dir, 'more.ts'), 'export const y = 2;\n');
    expect(await run()).toEqual({ ok: false, output: 'push_branch: access was withdrawn' });
    expect(git(bare, 'rev-parse', BRANCH)).toBe(pushed);
  });

  it('pushes nothing when the token is refused between the checks on the diff and the push', async () => {
    const dir = checkout();
    const bare = bareRemote(dir);
    redirectGitHub(bare);
    const { run } = push(dir, source({ ok: true, token: TOKEN }, { ok: false, reason: 'this worker lost job-1' }));
    expect(await run()).toEqual({ ok: false, output: 'push_branch: this worker lost job-1' });
    expect(git(bare, 'branch', '--list', BRANCH)).toBe('');
  });
});

describe("push_branch on the operator's token", () => {
  it('gives the token to no host but GitHub', async () => {
    const elsewhere = await askingServer();
    const dir = checkout();
    git(dir, 'config', `url.${elsewhere.url}.insteadOf`, 'https://github.com/');
    git(dir, 'config', 'http.proxy', '');
    const tool = pushBranchTool({
      worktreeRoot: dir,
      baseSha: firstCommit(dir),
      branch: BRANCH,
      treeId: 'job',
      store: new InMemoryEventStore(),
      gitToken: { repo: null, token: async () => ({ ok: true, token: TOKEN }) },
    });
    expect((await tool.execute({ id: 'g1', type: 'open-pr' } as Goal, {})).ok).toBe(false);
    expect(elsewhere.told).toEqual([]);
  });

  it('gives git an environment with none of the secrets, and records no token from the remote URL', async () => {
    const dir = checkout();
    const bare = bareRemote(dir);
    git(dir, 'remote', 'set-url', 'origin', `https://${TOKEN}@github.com/${REPO}.git`);
    git(dir, 'config', `url.${bare}.insteadOf`, `https://${TOKEN}@github.com/${REPO}.git`);
    // Git starts the remote's receiving end itself, so it shows what git was given.
    const dumped = join(dir, '.git', 'push-env');
    git(dir, 'config', 'remote.origin.receivepack', `env > ${dumped}; git-receive-pack`);

    const before = { ...process.env };
    cleanups.push(() => {
      for (const name of ['GITHUB_TOKEN', 'OPENROUTER_API_KEY']) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
      }
    });
    process.env['GITHUB_TOKEN'] = TOKEN;
    process.env['OPENROUTER_API_KEY'] = 'sk-or-house';

    const store = new InMemoryEventStore();
    const tool = pushBranchTool({ worktreeRoot: dir, baseSha: firstCommit(dir), branch: BRANCH, treeId: 'job', store });
    const result = await tool.execute({ id: 'g1', type: 'open-pr' } as Goal, {});
    expect(result.ok).toBe(true);
    const env = readFileSync(dumped, 'utf8');
    expect(env).not.toContain('sk-or-house');
    expect(env).not.toContain('GITHUB_TOKEN');
    expect(JSON.stringify([result, await store.list()])).not.toContain(TOKEN);
  });
});
