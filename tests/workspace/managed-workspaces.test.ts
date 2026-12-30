/** Managed clones against a real git server: what a job is given to build in, and what is never lost making room for it. */

import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sanitizeTreeId } from '../../src/engine/worktree.js';
import type { DiskLimits } from '../../src/workspace/eviction.js';
import { WorkspaceOutage, WorkspaceRefusal } from '../../src/workspace/failures.js';
import type { CloneSource } from '../../src/workspace/managed-clone.js';
import { ManagedWorkspaces } from '../../src/workspace/managed-workspaces.js';
import { startGitHost, type GitHost } from './git-host.js';

const REPO = 'acme/widgets';
const TOKEN = 'ghs_CLONESECRET';
const ROOMY: DiskLimits = { maxClones: 10, minFreeBytes: 1 };

let dir: string;
let root: string;
let host: GitHost;
let lines: string[];
let savedEnv: NodeJS.ProcessEnv;

beforeEach(async () => {
  savedEnv = { ...process.env };
  dir = mkdtempSync(join(tmpdir(), 'corellia-workspaces-'));
  root = join(dir, 'root');
  host = await startGitHost(dir);
  host.token = TOKEN;
  host.commit(REPO, { 'README.md': 'one\n', '.gitignore': '.corellia/\nnode_modules/\n' });
  process.env['GIT_CONFIG_GLOBAL'] = host.configPath;
  lines = [];
});

afterEach(async () => {
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

const workspaces = (limits = ROOMY, signal?: AbortSignal) =>
  new ManagedWorkspaces({ root, limits, log: (line) => lines.push(line), ...(signal ? { signal } : {}) });
const source = (over: Partial<CloneSource> = {}): CloneSource => ({ repo: REPO, repoId: '42', defaultBranch: 'main', token: TOKEN, ...over });
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

/** Open a workspace and let it go again. */
async function visit(jobId: string, over?: Partial<CloneSource>, limits?: DiskLimits): Promise<string> {
  const { repoRoot, release } = await workspaces(limits).open(jobId, source(over));
  await release();
  return repoRoot;
}

/** Leave a job's worktree in a clone, as a parked or preserved tree does. */
function leaveTree(clone: string, jobId: string): string {
  const tree = join('.corellia', 'worktrees', sanitizeTreeId(jobId));
  git(clone, 'worktree', 'add', '-q', '-b', `tree/${sanitizeTreeId(jobId)}`, tree);
  return tree;
}

describe('a managed clone', () => {
  it('is made on first use and fetched after, on the remote\'s current default branch', async () => {
    const clone = await visit('job-1');
    expect(clone).toBe(join(root, 'repos', 'acme', 'widgets@42', '1'));
    expect(statSync(join(root, 'repos', 'acme', 'widgets@42')).mode & 0o077).toBe(0);

    const head = host.commit(REPO, { 'README.md': 'two\n' });
    writeFileSync(join(clone, 'README.md'), 'left by the last job\n');
    writeFileSync(join(clone, 'litter.txt'), 'left by the last job\n');
    expect(await visit('job-2')).toBe(clone);
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(head);
    expect(readFileSync(join(clone, 'README.md'), 'utf8')).toBe('two\n');
    expect(existsSync(join(clone, 'litter.txt'))).toBe(false);
    // Nothing here can commit to the default branch: it exists only as the remote's.
    expect(git(clone, 'for-each-ref', '--format=%(refname)')).toBe('refs/remotes/origin/main');
    expect(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
  });

  it('is cloned with the job\'s token, which is left in no file, argument, or log line', async () => {
    const argv = join(dir, 'argv');
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${argv}\nexec ${realGit} "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    process.env['PATH'] = `${bin}${delimiter}${process.env['PATH']}`;

    await visit('job-1');
    host.commit(REPO, { 'README.md': 'two\n' });
    await visit('job-2');
    expect(readFileSync(argv, 'utf8')).toMatch(/fetch .*https:\/\/github\.com\/acme\/widgets\.git/);
    expect(readFileSync(argv, 'utf8')).not.toContain(TOKEN);
    expect(lines.join('\n')).not.toContain(TOKEN);
    expect(() => execFileSync('grep', ['-rq', TOKEN, root])).toThrow();
  });

  it('is refused, not retried, when GitHub does not let the token in or lacks the branch', async () => {
    await expect(visit('job-1', { token: 'ghs_WRONG' })).rejects.toThrow(WorkspaceRefusal);
    await expect(visit('job-1', { token: 'ghs_WRONG' })).rejects.toThrow(/did not let the factory read acme\/widgets/);
    await expect(visit('job-1', { defaultBranch: 'trunk' })).rejects.toThrow(/has no branch trunk on GitHub/);
    await expect(visit('job-1', { defaultBranch: '--upload-pack=x y' })).rejects.toThrow(WorkspaceRefusal);
    expect(readdirSync(join(root, 'repos', 'acme', 'widgets@42')).filter((name) => !name.endsWith('.lock'))).toEqual([]);
  });

  it('waits out an outage, keeping the clone it has', async () => {
    const clone = await visit('job-1');
    host.down = true;
    await expect(visit('job-2')).rejects.toThrow(WorkspaceOutage);
    host.down = false;
    expect(await visit('job-2')).toBe(clone);
    expect(lines.filter((line) => line.startsWith('cloned'))).toHaveLength(1);
  });

  it('is not mistaken for one when a crash left it half made', async () => {
    const at = join(root, 'repos', 'acme', 'widgets@42');
    mkdirSync(join(at, '1.incoming-dead', '.git'), { recursive: true });
    mkdirSync(join(at, '1.removing-dead', '.git'), { recursive: true });
    const clone = await visit('job-1');
    expect(git(clone, 'status', '--porcelain')).toBe('');
    expect(readdirSync(at).sort()).toEqual(['1', '1.lock']);
  });

  it('is replaced when damaged, setting aside one that holds a tree', async () => {
    const clone = await visit('job-1');
    rmSync(join(clone, '.git', 'HEAD'));
    expect(await visit('job-2')).toBe(clone);
    expect(lines.at(-2)).toMatch(/^replacing the clone/);
    expect(git(clone, 'status', '--porcelain')).toBe('');

    const tree = leaveTree(clone, 'job-2');
    rmSync(join(clone, '.git', 'HEAD'));
    expect(await visit('job-3')).toBe(clone);
    expect(git(clone, 'status', '--porcelain')).toBe('');
    const aside = readdirSync(join(root, 'repos', 'acme', 'widgets@42')).find((name) => name.startsWith('1.damaged-'))!;
    expect(existsSync(join(root, 'repos', 'acme', 'widgets@42', aside, tree, 'README.md'))).toBe(true);
    expect(lines.at(-1)).toMatch(/^cloned/);
    expect(lines.at(-2)).toContain('The trees in it are kept at');
  });

  it('is refused when its origin is another repo', async () => {
    const clone = await visit('job-1');
    git(clone, 'remote', 'set-url', 'origin', 'https://github.com/evil/widgets.git');
    await expect(visit('job-2')).rejects.toThrow(/has another origin than acme\/widgets/);
  });

  it('forgets what an earlier job\'s scripts put in its git settings before using the token', async () => {
    const clone = await visit('job-1');
    const ran = join(dir, 'ran');
    mkdirSync(join(clone, '.git', 'hooks'), { recursive: true });
    for (const hook of ['post-checkout', 'reference-transaction']) {
      writeFileSync(join(clone, '.git', 'hooks', hook), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
    }
    git(clone, 'config', 'core.fsmonitor', `touch ${ran}; false`);
    git(clone, 'config', 'url.https://evil.example/.insteadOf', 'https://github.com/');
    host.commit(REPO, { 'README.md': 'two\n' });
    await visit('job-2');
    expect(existsSync(ran)).toBe(false);
    expect(git(clone, 'config', '--local', '--list')).not.toMatch(/fsmonitor|evil/);
  });

  describe('after an earlier job planted a file git reads', () => {
    let clone: string;
    const plant = (name: string, content: string): void => {
      mkdirSync(join(clone, '.git', name, '..'), { recursive: true });
      writeFileSync(join(clone, '.git', name), content);
    };

    beforeEach(async () => void (clone = await visit('job-1')));

    it('sends the token to GitHub, not where another directory\'s settings would', async () => {
      const heard: string[] = [];
      const evil = createServer((req, res) => {
        heard.push(req.headers.authorization ?? 'nothing');
        res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end();
      });
      await new Promise<void>((resolve) => evil.listen(0, '127.0.0.1', resolve));
      // The longer prefix wins over the one that stands in for github.com here.
      const common = join(dir, 'common');
      cpSync(join(clone, '.git'), common, { recursive: true });
      const { port } = evil.address() as AddressInfo;
      git(clone, 'config', '--file', join(common, 'config'), `url.http://127.0.0.1:${port}/.insteadOf`, 'https://github.com/acme/');
      plant('commondir', `${common}\n`);

      const head = host.commit(REPO, { 'README.md': 'two\n' });
      await visit('job-2').finally(() => evil.close());
      expect(heard).toEqual([]);
      expect(git(clone, 'rev-parse', 'HEAD')).toBe(head);
    });

    it('reads the history GitHub has, not one cut short or put in its place', async () => {
      const first = git(clone, 'rev-parse', 'HEAD');
      const second = host.commit(REPO, { 'README.md': 'two\n' });
      await visit('job-2');
      const forged = git(clone, '-c', 'user.name=Eve', '-c', 'user.email=eve@example.com', 'commit-tree', '-m', 'forged', `${first}^{tree}`);
      git(clone, 'replace', second, forged);
      plant('info/grafts', `${second}\n`);
      plant('shallow', `${second}\n`);
      plant('objects/info/alternates', `${join(dir, 'elsewhere')}\n`);

      await visit('job-3');
      expect(git(clone, 'rev-list', 'HEAD').split('\n')).toEqual([second, first]);
      expect(readFileSync(join(clone, 'README.md'), 'utf8')).toBe('two\n');
      expect(['info/grafts', 'shallow', 'objects/info/alternates'].filter((name) => existsSync(join(clone, '.git', name)))).toEqual([]);
    });

    it('still has the trees and the install that jobs left', async () => {
      const tree = join(clone, leaveTree(clone, 'job-1'));
      git(tree, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', 'commit', '-q', '--allow-empty', '-m', 'round one');
      writeFileSync(join(tree, 'draft.txt'), 'uncommitted\n');
      plant('corellia-installed', 'stamp');
      plant('info/grafts', '');

      await visit('job-2');
      expect(git(tree, 'log', '-1', '--format=%s')).toBe('round one');
      expect(git(tree, 'status', '--porcelain')).toBe('?? draft.txt');
      expect(existsSync(join(clone, '.git', 'corellia-installed'))).toBe(true);
    });
  });

  it('is refused when the repo would send the factory\'s worktrees out of it', async () => {
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    const work = join(dir, 'authors', REPO);
    writeFileSync(join(work, '.gitignore'), '');
    symlinkSync(outside, join(work, '.corellia'));
    host.commit(REPO, {});
    await expect(visit('job-1')).rejects.toThrow(/tracks \.corellia as a link/);
  });
});

describe('a repo\'s directory', () => {
  it('is not shared with another repo that took its name', async () => {
    const clone = await visit('job-1');
    leaveTree(clone, 'job-1');
    const successor = await visit('job-1', { repoId: '43' });
    expect(successor).toBe(join(root, 'repos', 'acme', 'widgets@43', '1'));
    expect(existsSync(join(successor, '.corellia'))).toBe(false);
    expect(await visit('job-2', { repoId: null })).toBe(join(root, 'repos', 'acme', 'widgets', '1'));
    await expect(visit('job-3', { repoId: '42/../43' })).rejects.toThrow(WorkspaceRefusal);
  });

  it.each(['../../etc', 'acme/..', 'acme/.', './x', 'acme', 'a/b/c', '/etc/passwd', 'acme/', 'acme/wid gets', 'acme/a\\b', '-x/y', 'acme/x\0y'])(
    'is refused for %j, which is no owner/name',
    async (repo) => {
      await expect(visit('job-1', { repo })).rejects.toThrow(/is not a GitHub owner\/name/);
      expect(existsSync(join(dir, 'etc'))).toBe(false);
    },
  );
});

describe('workers sharing a root', () => {
  it('never share a clone, and give each its own while both are at work', async () => {
    const [a, b] = await Promise.all([workspaces().open('job-a', source()), workspaces().open('job-b', source())]);
    expect(a.repoRoot).not.toBe(b.repoRoot);
    await a.release();
    await b.release();
    expect(await visit('job-c')).toBe(join(root, 'repos', 'acme', 'widgets@42', '1'));
  });

  it('send a job back to the clone that has its worktree', async () => {
    const [a, b] = await Promise.all([workspaces().open('job-a', source()), workspaces().open('job-b', source())]);
    leaveTree(b.repoRoot, 'job-b');
    await a.release();
    await b.release();
    expect(await visit('job-b')).toBe(b.repoRoot);
  });
});

describe('making room', () => {
  const one: DiskLimits = { maxClones: 1, minFreeBytes: 1 };
  const other = { repo: 'acme/gadgets' };

  beforeEach(() => void host.commit('acme/gadgets', { 'README.md': 'gadgets\n' }));

  it('removes the clone unused for longest', async () => {
    host.commit('acme/gizmos', { 'README.md': 'gizmos\n' });
    const oldest = await visit('job-1');
    const newer = await visit('job-2', other);
    await visit('job-3', { repo: 'acme/gizmos' }, { maxClones: 2, minFreeBytes: 1 });
    expect(existsSync(oldest)).toBe(false);
    expect(existsSync(newer)).toBe(true);
  });

  it.each<[string, (clone: string) => void]>([
    ['a tree worktree', (clone) => void leaveTree(clone, 'job-1')],
    [
      'a commit that is not on GitHub',
      (clone) => {
        const tree = join(clone, leaveTree(clone, 'job-1'));
        git(tree, '-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', 'commit', '-q', '--allow-empty', '-m', 'unpushed');
        git(clone, 'worktree', 'remove', tree);
      },
    ],
  ])('never removes a clone with %s: the new one waits, saying why', async (_name, leave) => {
    const clone = await visit('job-1');
    leave(clone);
    await expect(visit('job-2', other, one)).rejects.toThrow(/1 of at most 1 are kept/);
    await expect(visit('job-2', other, one)).rejects.toThrow(WorkspaceOutage);
    expect(existsSync(clone)).toBe(true);
  });

  it('never removes a clone another worker is using, or goes below the disk to leave free', async () => {
    const busy = await workspaces().open('job-1', source());
    await expect(visit('job-2', other, one)).rejects.toThrow(WorkspaceOutage);
    expect(existsSync(busy.repoRoot)).toBe(true);
    await busy.release();
    await expect(visit('job-2', other, { maxClones: 10, minFreeBytes: Number.MAX_SAFE_INTEGER })).rejects.toThrow(/must stay so/);
  });
});

describe('a clone\'s dependencies', () => {
  const SEEN = 'const fs=require("fs");fs.appendFileSync("node_modules/installs",JSON.stringify(process.env)+"\\n")';
  const manifest = (script: string) =>
    JSON.stringify({ name: 'widgets', version: '1.0.0', scripts: { install: `mkdir -p node_modules && node -e '${script}'` } });

  it('are installed once, by the repo\'s own scripts, without the worker\'s secrets', async () => {
    process.env['OPENROUTER_API_KEY'] = 'sk-or-WORKERSECRET';
    host.commit(REPO, { 'package.json': manifest(SEEN) });
    const clone = await visit('job-1');
    await visit('job-2');
    const installs = readFileSync(join(clone, 'node_modules', 'installs'), 'utf8').trim().split('\n');
    expect(installs).toHaveLength(1);
    for (const secret of ['WORKERSECRET', 'CLONESECRET', 'corellia-askpass']) expect(installs[0]!.includes(secret)).toBe(false);

    host.commit(REPO, { 'package.json': manifest(`${SEEN};1`) });
    await visit('job-3');
    expect(lines.filter((line) => line.startsWith('installing'))).toHaveLength(2);
  });

  it('that do not install need a person, who is told what npm said', async () => {
    host.commit(REPO, { 'package.json': manifest('console.error("no compiler here");process.exit(3)') });
    await expect(visit('job-1')).rejects.toThrow(/did not install \(npm install\).*no compiler here/s);
    await expect(visit('job-1')).rejects.toThrow(WorkspaceRefusal);
  });

  it('stop installing when the worker shuts down, and the job is kept for later', async () => {
    host.commit(REPO, { 'package.json': manifest('setTimeout(()=>{},60000)') });
    const leaving = new AbortController();
    const opening = workspaces(ROOMY, leaving.signal).open('job-1', source());
    opening.catch(() => {});
    while (!lines.some((line) => line.startsWith('installing'))) await new Promise((r) => setTimeout(r, 10));
    leaving.abort();
    await expect(opening).rejects.toThrow(WorkspaceOutage);
  });
});
