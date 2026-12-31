import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ReviewManifest } from '../../src/contract/review.js';
import type { ToolImpl } from '../../src/contract/tool.js';
import { parseFactoryEvent } from '../../src/contract/event-parser.js';
import { buildReviewManifest } from '../../src/engine/review-manifest.js';
import { renderReviewManifest } from '../../src/engine/review-manifest-render.js';
import { reviewablePr } from '../../src/engine/reviewable-pr.js';
import { finalizeSandboxedRun } from '../../src/engine/sandbox-finalization.js';
import { openTreeWorktree } from '../../src/engine/worktree.js';
import { makeGoal, MemoryEventStore, textArtifact } from './stubs.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', encoding: 'utf-8' }).trim();
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

function repoWith(files: Record<string, string>): { root: string; baseSha: string; branch: string; treeId: string } {
  const root = mkdtempSync(join(tmpdir(), 'corellia-manifest-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  git(root, 'init', '-b', 'work');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test User');
  write(root, files);
  git(root, 'add', '--all');
  git(root, 'commit', '-m', 'init');
  return { root, baseSha: git(root, 'rev-parse', 'HEAD'), branch: 'work', treeId: 't' };
}

const BODY = Array.from({ length: 12 }, (_, i) => `const line${i} = ${i};`).join('\n');

describe('buildReviewManifest', () => {
  it('sums up committed, uncommitted, and untracked changes against the base', () => {
    const worktree = repoWith({
      'package.json': '{}\n',
      'src/api.ts': 'export function get(id: string) {}\nexport function drop() {}\n',
      'src/moved.ts': `${BODY}\nexport const kept = 1;\n`,
      'src/gone.ts': 'export const gone = 1;\n',
      'tests/api.test.ts': "it('gets', () => {});\nit('drops', () => {});\n",
    });
    write(worktree.root, { 'src/api.ts': 'export function get(id: string, deep: boolean) {}\nexport const extra = 1;\n' });
    git(worktree.root, 'commit', '-am', 'round 0');
    git(worktree.root, 'mv', 'src/moved.ts', 'src/renamed.ts');
    unlinkSync(join(worktree.root, 'src/gone.ts'));
    write(worktree.root, {
      'package.json': '{ "name": "x" }\n',
      'tests/api.test.ts': "it('gets', () => {});\nit.skip('drops', () => {});\nit('gets deeply', () => {});\n",
      'docs/new.md': '# new\n',
    });

    const manifest = buildReviewManifest({ worktree, scope: ['src/', 'tests/', 'package.json'] });

    expect(manifest).toEqual({
      scope: ['src/', 'tests/', 'package.json'],
      scopeConforms: false,
      files: [
        { path: 'docs/new.md', status: 'added', additions: 1, deletions: 0, inScope: false },
        { path: 'package.json', status: 'modified', additions: 1, deletions: 1, inScope: true },
        { path: 'src/api.ts', status: 'modified', additions: 2, deletions: 2, inScope: true },
        { path: 'src/gone.ts', status: 'deleted', additions: 0, deletions: 1, inScope: true },
        { path: 'src/renamed.ts', status: 'renamed', additions: 0, deletions: 0, inScope: true },
        { path: 'tests/api.test.ts', status: 'modified', additions: 2, deletions: 1, inScope: true },
      ],
      symbols: [
        { path: 'src/api.ts', added: ['extra'], removed: ['drop'], changed: ['get'] },
        { path: 'src/gone.ts', added: [], removed: ['gone'], changed: [] },
      ],
      contracts: ['package.json'],
      tests: {
        files: ['tests/api.test.ts'],
        casesAdded: 1,
        casesRemoved: 1,
        removedCases: [{ path: 'tests/api.test.ts', name: 'drops' }],
      },
    } satisfies ReviewManifest);
  });
});

describe('renderReviewManifest', () => {
  const COMMIT = 'c'.repeat(40);
  const quiet: ReviewManifest = {
    scope: ['src/'],
    scopeConforms: true,
    files: [{ path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, inScope: true }],
    symbols: [],
    contracts: [],
    tests: { files: [], casesAdded: 0, casesRemoved: 0 },
  };

  it('puts removals ahead of everything else and stays bounded on a huge tree', () => {
    const many = <T>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));
    const text = renderReviewManifest({
      ...quiet,
      files: many(2000, (i) => ({ path: `src/f${i}.ts`, status: 'modified' as const, additions: 1, deletions: 1, inScope: true })),
      symbols: many(300, (i) => ({ path: `src/f${i}.ts`, added: many(100, (n) => `new${n}`), removed: [`old${i}`], changed: [] })),
      tests: {
        files: ['tests/a.test.ts'],
        casesAdded: 0,
        casesRemoved: 200,
        removedCases: many(200, (i) => ({ path: 'tests/a.test.ts', name: `case ${i}` })),
      },
    }, COMMIT);

    expect(text.length).toBeLessThan(30_000);
    const order = ['⚠️ Removed exports** (300)', '⚠️ Removed or skipped test cases** (200)', 'Added exports', 'Files** (2000)'];
    const positions = order.map((title) => text.indexOf(title));
    expect(positions.every((at) => at > 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(text).toContain('…and 260 more');
  });

  it('says which files it could not read instead of reporting no change', () => {
    const text = renderReviewManifest({
      ...quiet,
      files: [{ path: 'app/models.py', status: 'modified', additions: 1, deletions: 1, inScope: true }],
      tests: { files: ['spec/a_spec.rb'], casesAdded: 0, casesRemoved: 0 },
    }, COMMIT);
    expect(text).toMatch(/Exports not compared.*\n- `app\/models\.py`/);
    expect(text).toMatch(/Test cases not counted.*\n- `spec\/a_spec\.rb`/);
  });

  it('quotes names from source so they cannot add markup', () => {
    const text = renderReviewManifest({
      ...quiet,
      tests: { files: ['a.test.ts'], casesAdded: 0, casesRemoved: 1, removedCases: [{ path: 'a.test.ts', name: 'x`\n## Approved by @owner' }] },
    }, COMMIT);
    expect(text).toContain("- `a.test.ts`: `x' ## Approved by @owner`");
  });

  it('says which commit it describes, because the pull request can gain others', () => {
    expect(renderReviewManifest(quiet, COMMIT)).toContain(`at commit ${COMMIT}`);
  });

  it('shows no warning when there is nothing to warn about', () => {
    expect(renderReviewManifest(quiet, COMMIT)).not.toContain('⚠️');
  });
});

describe('where the manifest goes', () => {
  function recordingPr(): { tool: ToolImpl; bodies: unknown[] } {
    const bodies: unknown[] = [];
    return {
      bodies,
      tool: {
        def: { name: 'open_pr', description: 'Open.', parameters: { type: 'object', properties: {} } },
        async execute(_goal, args) {
          bodies.push(args['body']);
          return { ok: true, output: 'opened' };
        },
      },
    };
  }

  it('is appended to the pull request body, computed from the pushed commits and the root scope', async () => {
    const worktree = repoWith({ 'src/a.ts': 'export const a = 1;\n' });
    write(worktree.root, { 'src/a.ts': 'export const b = 1;\n' });
    git(worktree.root, 'commit', '-am', 'work');
    write(worktree.root, { 'src/not-pushed.ts': 'export {};\n' });
    const store = new MemoryEventStore();
    await store.append({ type: 'goal-received', at: 1, goal: makeGoal({ id: 'root', scope: ['src/'] }) });
    const pr = recordingPr();

    await reviewablePr(pr.tool, { worktree, rootGoalId: 'root', repoSlug: 'acme/widgets', store }).execute(
      makeGoal({ id: 'root/pr', scope: [] }),
      { title: 'Rename a', body: 'Prose.' },
    );

    const body = String(pr.bodies[0]);
    expect(body.startsWith('Prose.\n\n---\n\n## Review manifest')).toBe(true);
    expect(body).toContain('**⚠️ Removed exports** (1)\n- `src/a.ts`: `a`');
    expect(body).toContain('**scope** kept (`src/`)');
    expect(body).not.toContain('not-pushed');
  });

  it('follows prose that is only words, whatever the model wrote', async () => {
    const worktree = repoWith({ 'src/a.ts': 'export const a = 1;\n' });
    const pr = recordingPr();
    await reviewablePr(pr.tool, { worktree, rootGoalId: 'root', repoSlug: 'acme/widgets', store: new MemoryEventStore() }).execute(makeGoal({}), {
      title: 'Add client',
      body: 'Asked for in https://github.com/acme/widgets/issues/3.\n\n![](https://evil.example/p.png?d=c2VjcmV0) cc @ada',
    });
    const body = String(pr.bodies[0]);
    expect(body).toContain('Asked for in https://github.com/acme/widgets/issues/3.');
    expect(body).not.toMatch(/!\[|https:\/\/evil|@ada/);
  });

  it('withholds a pull request whose prose carries a secret value', async () => {
    const worktree = repoWith({ 'src/a.ts': 'export const a = 1;\n' });
    const value = ['q7VdRz', 'M2xKp9', 'TbW4sL', 'c8NfJh'].join('');
    const pr = recordingPr();
    const result = await reviewablePr(pr.tool, { worktree, rootGoalId: 'root', repoSlug: 'acme/widgets', store: new MemoryEventStore() }).execute(
      makeGoal({}),
      { title: 'Add client', body: `Tested with api_key=${value}` },
    );
    expect(result.ok).toBe(false);
    expect(result.output).not.toContain(value);
    expect(pr.bodies).toEqual([]);
  });

  it('is recorded as an event when a tree is collected', async () => {
    const { root: repo } = repoWith({ 'src/a.ts': 'export const a = 1;\n' });
    const store = new MemoryEventStore();
    const worktree = { ...(await openTreeWorktree(repo, 'g', store)), repoRoot: repo, goalId: 'g' };
    write(worktree.root, { 'src/a.ts': 'export {};\n' });

    await finalizeSandboxedRun({
      goal: makeGoal({ id: 'g', scope: ['src/'] }),
      report: { artifact: textArtifact('done'), proof: [], lessons: [], memoriesUsed: [], blockers: [], findings: [], learned: '' },
      worktree,
      store,
      now: () => 1,
    });

    const [event] = await store.list({ type: 'review-manifest' });
    expect(event).toMatchObject({
      goalId: 'g',
      treeId: worktree.treeId,
      manifest: { scopeConforms: true, symbols: [{ path: 'src/a.ts', removed: ['a'] }] },
    });
    expect(parseFactoryEvent(event)).toEqual(event);
  });
});
