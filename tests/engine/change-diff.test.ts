import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseFactoryEvent } from '../../src/contract/event-parser.js';
import type { FactoryEvent } from '../../src/contract/events.js';
import type { FileDiff } from '../../src/contract/review.js';
import { buildChangeDiff } from '../../src/engine/change-diff.js';
import { finalizeSandboxedRun } from '../../src/engine/sandbox-finalization.js';
import { openTreeWorktree } from '../../src/engine/worktree.js';
import { checkConformance } from '../../src/eventlog/conformance.js';
import { makeGoal, MemoryEventStore, textArtifact } from './stubs.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

type Files = Record<string, string | Buffer>;

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', encoding: 'utf-8' }).trim();
}

function write(root: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

function repoWith(files: Files): { root: string; baseSha: string } {
  const root = mkdtempSync(join(tmpdir(), 'corellia-diff-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test User');
  write(root, files);
  git(root, 'add', '--all');
  git(root, 'commit', '-m', 'init');
  return { root, baseSha: git(root, 'rev-parse', 'HEAD') };
}

/** What is recorded when `before` becomes `after`, by path. */
function diffOf(before: Files, after: Files): Record<string, FileDiff> {
  const worktree = repoWith(before);
  write(worktree.root, after);
  return byPath(buildChangeDiff({ worktree, scope: [] }).files);
}

const byPath = (files: FileDiff[]) => Object.fromEntries(files.map((f) => [f.path, f]));
const lines = (n: number, of: (i: number) => string) => Array.from({ length: n }, (_, i) => `${of(i)}\n`).join('');

/** Joined at run time, so this file holds nothing a secret scanner would report. */
const shaped = (...parts: string[]) => parts.join('');
const TOKEN = shaped('gh', 'p_', 'a1B2c3D4e'.repeat(4));
const PASSWORD = shaped('q7VdRz', 'M2xKp9', 'TbW4sL');
const NEW_PASSWORD = shaped('Zt5bQn', 'W8rLc3', 'HyD1vK');
const KEY_BODY = Array.from({ length: 12 }, (_, i) => Buffer.from(`${i} `.repeat(24)).toString('base64').slice(0, 60));
const PEM = [shaped('-----BEGIN ', 'PRIVATE KEY-----'), ...KEY_BODY, shaped('-----END ', 'PRIVATE KEY-----')].join('\n');

describe('buildChangeDiff', () => {
  it('records the lines of every changed file: committed, uncommitted, and not yet tracked', () => {
    const worktree = repoWith({ 'src/a.ts': 'one\ntwo\nthree\n', 'src/gone.ts': 'gone\n', 'src/old.ts': lines(20, (i) => `line ${i}`), 'src/same.ts': 'same\n' });
    write(worktree.root, { 'src/a.ts': 'one\n2\nthree\n' });
    git(worktree.root, 'commit', '-am', 'round 0');
    write(worktree.root, { 'src/a.ts': 'one\n2\nthree\nfour', 'notes/new.md': '# new\n' });
    unlinkSync(join(worktree.root, 'src/gone.ts'));
    renameSync(join(worktree.root, 'src/old.ts'), join(worktree.root, 'src/new.ts'));

    expect(buildChangeDiff({ worktree, scope: ['src/'] })).toEqual({
      total: 4,
      files: [
        { path: 'notes/new.md', status: 'added', additions: 1, deletions: 0, inScope: false, patch: '@@ -0,0 +1 @@\n+# new' },
        {
          path: 'src/a.ts',
          status: 'modified',
          additions: 2,
          deletions: 1,
          inScope: true,
          patch: '@@ -1,3 +1,4 @@\n one\n-two\n+2\n three\n+four\n\\ No newline at end of file',
        },
        { path: 'src/gone.ts', status: 'deleted', additions: 0, deletions: 1, inScope: true, patch: '@@ -1 +0,0 @@\n-gone' },
        { path: 'src/new.ts', from: 'src/old.ts', status: 'renamed', additions: 0, deletions: 0, inScope: true, patch: '' },
      ],
    });
  });

  it('names a binary file, and is not told by the repo that a text file is one', () => {
    const got = diffOf({ '.gitattributes': '*.ts -diff\n', 'a.ts': 'a\n', 'logo.png': Buffer.from([0x89, 0, 1, 2]) }, { 'a.ts': 'b\n', 'logo.png': Buffer.from([0x89, 0, 3]) });
    expect(got['a.ts']!.patch).toBe('@@ -1 +1 @@\n-a\n+b');
    expect(got['logo.png']).toMatchObject({ omitted: 'binary' });
    expect(got['logo.png']).not.toHaveProperty('patch');
  });

  it('keeps one file, one line, and the whole record within their limits, and says what it cut', () => {
    const got = diffOf(
      { 'huge.json': 'x' },
      {
        'a-wide.txt': `${'w'.repeat(5_000)}\n`,
        'b-long.txt': lines(5_000, (i) => `line number ${i}`),
        'huge.json': 'x'.repeat(3 * 1024 * 1024),
        ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`many/${10 + i}.txt`, lines(5_000, (k) => `line number ${k}`)])),
      },
    );
    expect(got['a-wide.txt']!.patch).toBe(`@@ -0,0 +1 @@\n+${'w'.repeat(1_000)}… [4000 more characters]`);
    expect(got['b-long.txt']).toMatchObject({ cut: true, additions: 5_000 });
    expect(got['b-long.txt']!.patch!.length).toBeLessThanOrEqual(32 * 1024);
    expect(got['b-long.txt']!.patch).toMatch(/\n\+line number \d+$/);
    expect(got['huge.json']).toMatchObject({ omitted: 'file-too-large' });
    expect(got['many/21.txt']).toMatchObject({ omitted: 'record-full' });
    expect(JSON.stringify(got).length).toBeLessThan(300 * 1024);
  });

  it('lists the first files of a very large change and says how many there were', () => {
    const worktree = repoWith({ a: 'a\n' });
    write(worktree.root, Object.fromEntries(Array.from({ length: 230 }, (_, i) => [`f/${i}`, 'x\n'])));
    const got = buildChangeDiff({ worktree, scope: [] });
    expect([got.files.length, got.total]).toEqual([200, 230]);
  });
});

describe('credentials in a diff', () => {
  const textOf = (got: Record<string, FileDiff>) => JSON.stringify(got);

  it('withholds a value on a removed line, which the gate on added lines never judges', () => {
    const got = diffOf({ 'src/client.ts': `export const url = 'x';\nconst githubToken = '${TOKEN}';\n` }, { 'src/client.ts': "export const url = 'x';\nconst githubToken = process.env.GITHUB_TOKEN;\n" });
    expect(got['src/client.ts']!.patch).toBe(
      "@@ -1,2 +1,2 @@\n export const url = 'x';\n-[withheld: this line may hold a credential]\n+const githubToken = process.env.GITHUB_TOKEN;",
    );
  });

  it('withholds a value on an added line, on a line that did not change, and in the line git quotes after a hunk header', () => {
    const settings = (password: string, port: number) => `db_password: ${password}\n${lines(8, (i) => `  option_${i}: on`)}port: ${port}\n`;
    const got = diffOf(
      { 'near.yml': `password: ${PASSWORD}\nport: 1\n`, 'rotated.yml': settings(PASSWORD, 1), 'far.yml': settings(PASSWORD, 1) },
      { 'near.yml': `password: ${PASSWORD}\nport: 2\n`, 'rotated.yml': settings(NEW_PASSWORD, 1), 'far.yml': settings(PASSWORD, 2) },
    );
    expect(got['near.yml']!.patch).toContain('port: 2');
    expect(got['rotated.yml']!.patch).toMatch(/\n-\[withheld.*\n\+\[withheld/);
    expect(got['far.yml']!.patch).toContain('@@ -7,4 +7,4 @@\n');
    for (const value of [PASSWORD, NEW_PASSWORD]) expect(textOf(got)).not.toContain(value);
  });

  it('withholds the middle of a private key, where nothing near it says what it is', () => {
    const file = (note: string) => `const pem = \`\n${PEM.split('\n').slice(0, 7).join('\n')}\n${note}${PEM.split('\n').slice(7).join('\n')}\n\`;\n`;
    const got = diffOf({ 'src/pem.ts': file('') }, { 'src/pem.ts': file('extra\n') });
    expect(got['src/pem.ts']).toMatchObject({ additions: 1, deletions: 0 });
    for (const line of KEY_BODY) expect(textOf(got)).not.toContain(line);
  });

  it('does not open a file whose name says it holds credentials, but does open code about them', () => {
    const got = diffOf({ '.env': 'PLAIN=hunter2\n', 'src/credentials/store.ts': 'a\n' }, { '.env': 'PLAIN=hunter3\n', 'src/credentials/store.ts': 'b\n' });
    expect(got['.env']).toMatchObject({ omitted: 'credential-file' });
    expect(got['src/credentials/store.ts']!.patch).toBe('@@ -1 +1 @@\n-a\n+b');
    expect(textOf(got)).not.toContain('hunter');
  });
});

describe('when the diff is recorded', () => {
  async function finish(blockers: string[], change: Files): Promise<FactoryEvent[]> {
    const { root: repo } = repoWith({ 'src/a.ts': `const apiToken = '${TOKEN}';\n` });
    const store = new MemoryEventStore();
    const goal = makeGoal({ id: 'g', scope: ['src/'] });
    await store.append({ type: 'goal-received', at: 1, goalId: 'g', goal });
    const worktree = { ...(await openTreeWorktree(repo, 'g', store)), repoRoot: repo, goalId: 'g' };
    write(worktree.root, change);
    await finalizeSandboxedRun({
      goal,
      report: { artifact: textArtifact('done'), proof: [], lessons: [], memoriesUsed: [], blockers, findings: [], learned: '' },
      worktree,
      store,
      now: () => 1,
    });
    return store.list();
  }

  it.each([
    ['collected, though nothing is pushed', [], 'worktree-collected'],
    ['kept because it was blocked', ['the secret-value gate refused it'], 'worktree-preserved'],
  ])('is there for a tree that is %s', async (_how, blockers, ending) => {
    const events = await finish(blockers, { 'src/a.ts': "const apiToken = '';\n", 'src/b.ts': `const password = '${PASSWORD}';\n` });
    const recorded = events.filter((e) => e.type === 'diff-recorded');
    expect(recorded).toMatchObject([{ goalId: 'g', diff: { total: 2, files: [{ path: 'src/a.ts' }, { path: 'src/b.ts', patch: expect.stringContaining('withheld') }] } }]);
    expect(events.map((e) => e.type).slice(-2)).toContain(ending);
    for (const value of [TOKEN, PASSWORD]) expect(JSON.stringify(recorded)).not.toContain(value);
    expect(events.map((e) => parseFactoryEvent(e))).toEqual(events);
    expect(checkConformance(events)).toEqual([]);
  });

  it('is not recorded when nothing changed', async () => {
    expect((await finish([], {})).filter((e) => e.type === 'diff-recorded')).toEqual([]);
  });
});
