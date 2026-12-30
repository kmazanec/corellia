/**
 * A downloaded file on its way to the pull request: it is described, not
 * decoded, wherever the factory quotes files, and the bytes that are pushed are
 * the bytes that were downloaded.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { salvageWorktreeArtifact } from '../../src/engine/attempt/worktree-salvage.js';
import { readFileBody } from '../../src/engine/file-body.js';
import { pushBranchTool } from '../../src/engine/pr-tools.js';
import { createFileTools } from '../../src/engine/tools.js';
import { diffBodiesWithinScope, worktreeFilesArtifact } from '../../src/engine/worktree.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { makeGoal } from './stubs.js';
import { firstCommit } from '../helpers/first-commit.js';

const FORM = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0xfe, 0x0d, 0x0a]);
const PLACEHOLDER = `[binary file: ${FORM.length} bytes, sha256 ${sha256(FORM)}]`;
const PUBLISHED = 'Mirrors: https://example.org/tree/main and the corellia archive.\n';

let repo: string;
let remote: string;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'vendored-'));
  remote = mkdtempSync(join(tmpdir(), 'vendored-remote-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  write('README.md', '# fixture\n');
  git('add', '.');
  git('commit', '-qm', 'fixture');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repo, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

function git(...args: string[]): Buffer {
  return execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
}
function write(path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}
function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

describe('quoting a file', () => {
  it('names a binary file by size and digest wherever files are read into an artifact', () => {
    const base = git('rev-parse', 'HEAD').toString().trim();
    write('public/f1040.pdf', FORM);
    write('public/note.txt', 'été\n');

    const expected = [
      { path: 'public/f1040.pdf', content: PLACEHOLDER },
      { path: 'public/note.txt', content: 'été\n' },
    ];
    expect(salvageWorktreeArtifact(repo, ['public/'])?.files).toEqual(expected);
    expect(worktreeFilesArtifact(repo, base)?.files).toEqual(expected);
    expect(diffBodiesWithinScope(repo, ['public/'], base).map((b) => b.body)).toEqual([PLACEHOLDER, 'été\n']);
  });

  it('answers read_file with the same line, so its bytes never enter a transcript', async () => {
    write('public/f1040.pdf', FORM);
    const { readFile } = createFileTools(repo);
    expect(await readFile.execute(makeGoal(), { path: 'public/f1040.pdf' })).toEqual({ ok: true, output: PLACEHOLDER });
  });

  it('quotes only the opening of a very large text file', () => {
    write('data.csv', 'a,b,c\n'.repeat(200_000));
    const body = readFileBody(repo, 'data.csv');
    expect(body).toContain('[large file: 1200000 bytes');
    expect(body.length).toBeLessThan(21_000);
  });
});

describe('pushing a branch that vendors files', () => {
  async function push(store: InMemoryEventStore) {
    vi.stubEnv('GITHUB_TOKEN', 'not-a-real-token');
    const tool = pushBranchTool({ worktreeRoot: repo, baseSha: firstCommit(repo), branch: 'work', treeId: 't', store });
    return tool.execute(makeGoal({ type: 'open-pr' }), {});
  }
  async function recordDownload(store: InMemoryEventStore, path: string, content: string | Buffer) {
    await store.append({
      type: 'asset-acquired',
      at: 0,
      goalId: 'leaf',
      asset: {
        url: `https://example.org/${path}`,
        path,
        sha256: sha256(content),
        bytes: content.length,
        contentType: 'application/octet-stream',
      },
    });
  }

  beforeEach(() => {
    execFileSync('git', ['clone', '-q', '--bare', repo, remote]);
    git('remote', 'add', 'origin', remote);
    git('fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*');
    git('checkout', '-qb', 'work');
  });

  it('pushes the exact bytes, whatever words the publisher used', async () => {
    const store = new InMemoryEventStore();
    write('public/f1040.pdf', FORM);
    write('public/mirrors.txt', PUBLISHED);
    await recordDownload(store, 'public/f1040.pdf', FORM);
    await recordDownload(store, 'public/mirrors.txt', PUBLISHED);

    expect(await push(store)).toMatchObject({ ok: true });
    const pushed = execFileSync('git', ['-C', remote, 'show', 'work:public/f1040.pdf']);
    expect(pushed.equals(FORM)).toBe(true);
  });

  it('still refuses the same words in a file the factory wrote or edited', async () => {
    const store = new InMemoryEventStore();
    await recordDownload(store, 'public/mirrors.txt', PUBLISHED);
    write('public/mirrors.txt', `${PUBLISHED}edited\n`);
    const result = await push(store);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('process-clean');
  });

  it('reads a diff larger than a megabyte instead of taking it for a clean one', async () => {
    write('data/table.csv', `${'a,b,c\n'.repeat(400_000)}see tree/abc123\n`);
    const result = await push(new InMemoryEventStore());
    expect(result.ok).toBe(false);
    expect(result.output).toContain('process-clean');
  });

  it('holds a push to what it adds, not to what the repo already had', async () => {
    git('checkout', '-q', 'main');
    write('docs/links.md', PUBLISHED);
    git('add', '.');
    git('commit', '-qm', 'links');
    git('push', '-q', 'origin', 'main');
    git('checkout', '-q', '-B', 'work');
    write('src/a.ts', 'export const a = 1;\n');
    expect(await push(new InMemoryEventStore())).toMatchObject({ ok: true });
  });
});
