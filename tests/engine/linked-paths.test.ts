/**
 * The file tools in a worktree whose files include links: what a link may lead
 * to, and what no path may name. The worktree is a real one, so `.git` is the
 * file git puts there and `node_modules` is the link the lifecycle makes.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolImpl } from '../../src/contract/tool.js';
import { Broker } from '../../src/engine/broker.js';
import { createFileTools } from '../../src/engine/tools.js';
import { commitRound, openTreeWorktree, worktreeFilesArtifact, type TreeWorktree } from '../../src/engine/worktree.js';
import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { createRegistry } from '../../src/library/registry.js';
import { starterTypes } from '../../src/library/starter-types.js';
import { makeGoal } from './stubs.js';

let base: string;
let clone: string;
let root: string;
let worktree: TreeWorktree;

const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function link(path: string, target: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  symlinkSync(target, join(root, path));
}

const run = (tool: ToolImpl, args: Record<string, unknown>, scope: string[] = []) => tool.execute(makeGoal({ scope }), args);

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'linked-paths-')));
  clone = join(base, 'clone');
  put(join(clone, 'src/a.ts'), 'export const a = 1;\n');
  put(join(clone, 'lib/b.ts'), 'export const b = 2;\n');
  put(join(clone, 'node_modules/dep/index.d.ts'), 'export declare const installed: true;\n');
  put(join(clone, '.gitignore'), 'node_modules\n');
  put(join(base, 'outside/secret.txt'), 'TOKEN=outside\n');
  git(base, 'init', '-q', 'clone');
  git(clone, 'config', 'user.email', 'test@example.com');
  git(clone, 'config', 'user.name', 'Test');
  git(clone, 'add', '--all');
  git(clone, 'commit', '-qm', 'base');
  const opened = await openTreeWorktree(clone, 'g', new InMemoryEventStore());
  worktree = { ...opened, repoRoot: clone, goalId: 'g' };
  root = worktree.root;
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('a link that leads out of the worktree', () => {
  it('is followed by no tool', async () => {
    const tools = createFileTools(root);
    link('src/out', join(base, 'outside'));
    link('src/secret.ts', join(base, 'outside/secret.txt'));

    for (const [tool, args] of [
      [tools.readFile, { path: 'src/out/secret.txt' }],
      [tools.readFile, { path: 'src/secret.ts' }],
      [tools.listDir, { path: 'src/out' }],
      [tools.search, { pattern: 'TOKEN', path: 'src/out' }],
      [tools.search, { pattern: 'TOKEN', path: 'src/secret.ts' }],
      [tools.writeFile, { path: 'src/out/new.txt', content: 'x' }],
      [tools.writeFile, { path: 'src/secret.ts', content: 'x' }],
      [tools.editFile, { path: 'src/secret.ts', old_string: 'outside', new_string: 'x' }],
      [tools.deleteFile, { path: 'src/out/secret.txt' }],
    ] as [ToolImpl, Record<string, unknown>][]) {
      const result = await run(tool, args, ['src/']);
      expect(result, `${tool.def.name} ${JSON.stringify(args)}`).toMatchObject({ ok: false });
      expect(result.output).toContain('outside the sandbox root');
      expect(result.output).not.toContain('TOKEN');
    }
    expect(readFileSync(join(base, 'outside/secret.txt'), 'utf-8')).toBe('TOKEN=outside\n');
    expect(existsSync(join(base, 'outside/new.txt'))).toBe(false);
    expect((await run(tools.search, { pattern: 'TOKEN' })).output).toBe('');
  });

  it('is refused when it leads nowhere yet, because a write would create what it names', async () => {
    link('src/later.txt', join(base, 'outside/later.txt'));
    const result = await run(createFileTools(root).writeFile, { path: 'src/later.txt', content: 'x' }, ['src/']);
    expect(result.ok).toBe(false);
    expect(existsSync(join(base, 'outside/later.txt'))).toBe(false);
  });

  it('can be deleted, which removes the link and not what it leads to', async () => {
    link('src/out', join(base, 'outside'));
    expect(await run(createFileTools(root).deleteFile, { path: 'src/out' }, ['src/'])).toMatchObject({ ok: true });
    expect(existsSync(join(root, 'src/out'))).toBe(false);
    expect(existsSync(join(base, 'outside/secret.txt'))).toBe(true);
  });

  it('is named by its target in the tree artifact, never copied into it', () => {
    link('src/secret.ts', join(base, 'outside/secret.txt'));
    put(join(root, 'src/new.ts'), 'export const n = 1;\n');
    expect(worktreeFilesArtifact(root, worktree.baseSha)?.files).toEqual([
      { path: 'src/new.ts', content: 'export const n = 1;\n' },
      { path: 'src/secret.ts', content: `[link to ${join(base, 'outside/secret.txt')}]` },
    ]);
  });
});

describe('a link that stays in the worktree', () => {
  it('is read through', async () => {
    link('src/lib', '../lib');
    const tools = createFileTools(root);
    expect(await run(tools.readFile, { path: 'src/lib/b.ts' }, ['src/'])).toEqual({ ok: true, output: 'export const b = 2;\n' });
    expect((await run(tools.search, { pattern: 'const b', path: 'src/lib' }, ['src/'])).output).toBe('src/lib/b.ts:1: export const b = 2;');
  });

  it('is written through only when what it leads to is in scope too', async () => {
    link('src/lib', '../lib');
    const { writeFile, editFile } = createFileTools(root);
    const write = { path: 'src/lib/b.ts', content: 'changed\n' };

    const refused = await run(writeFile, write, ['src/']);
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain("outside the goal's declared scope");
    expect(refused.output).toContain('lib/b.ts');
    expect((await run(editFile, { path: 'src/lib/b.ts', old_string: '2', new_string: '3' }, ['src/'])).ok).toBe(false);
    expect(readFileSync(join(root, 'lib/b.ts'), 'utf-8')).toBe('export const b = 2;\n');

    expect((await run(writeFile, write, ['src/', 'lib/'])).ok).toBe(true);
    expect(readFileSync(join(root, 'lib/b.ts'), 'utf-8')).toBe('changed\n');
  });
});

describe('.git', () => {
  it('is refused at any depth, in any letter case, and through a link', async () => {
    link('docs/theme', '../../../../.git');
    const tools = createFileTools(root);
    for (const path of ['.git', '.GIT', '.git/config', 'vendor/sub/.Git/hooks/pre-commit', 'docs/theme/config', 'src/../.git']) {
      for (const tool of [tools.writeFile, tools.readFile, tools.listDir, tools.search, tools.deleteFile]) {
        const result = await run(tool, { path, content: 'x', pattern: 'x' });
        expect(result, `${tool.def.name} ${path}`).toMatchObject({ ok: false });
      }
    }
    expect(lstatSync(join(root, '.git')).isFile()).toBe(true);
    expect(git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe(worktree.branch);
  });

  it('cannot be given a setting that runs a command in the factory', async () => {
    link('docs/theme', '../../../../.git');
    const marker = join(base, 'ran');
    const config = `${readFileSync(join(clone, '.git/config'), 'utf-8')}[core]\n\tfsmonitor = "touch ${marker}; false"\n`;
    await run(createFileTools(root).writeFile, { path: 'docs/theme/config', content: config }, ['docs/']);
    put(join(root, 'docs/page.md'), '# Page\n');
    commitRound(worktree, 0, 'round');
    expect(existsSync(marker)).toBe(false);
  });

  it('is left out of a search of the whole repo', async () => {
    expect((await run(createFileTools(clone).search, { pattern: 'example\\.com' })).output).toBe('');
  });

  it('leaves names that merely begin with it alone', async () => {
    const { writeFile } = createFileTools(root);
    expect((await run(writeFile, { path: '.github/workflows/ci.yml', content: 'on: push\n' })).ok).toBe(true);
    expect((await run(writeFile, { path: '.gitattributes', content: '* text\n' })).ok).toBe(true);
  });
});

describe('installed dependencies', () => {
  it('are read through the link the lifecycle makes to them, and never written', async () => {
    const tools = createFileTools(root);
    expect(lstatSync(join(root, 'node_modules')).isSymbolicLink()).toBe(true);
    expect((await run(tools.readFile, { path: 'node_modules/dep/index.d.ts' })).output).toContain('installed');
    expect((await run(tools.listDir, { path: 'node_modules' })).output).toBe('dep/');
    expect((await run(tools.search, { pattern: 'installed', path: 'node_modules/dep' })).ok).toBe(true);
    expect((await run(tools.writeFile, { path: 'node_modules/dep/index.d.ts', content: 'x' })).ok).toBe(false);
    expect((await run(tools.deleteFile, { path: 'node_modules/dep/index.d.ts' })).ok).toBe(false);
  });

  it('are the only thing in the clone a link may lead to', async () => {
    put(join(clone, '.env'), 'TOKEN=clone\n');
    link('src/env', '../../../../.env');
    expect((await run(createFileTools(root).readFile, { path: 'src/env' })).ok).toBe(false);
  });
});

describe('the broker', () => {
  const brokered = async (name: string, args: Record<string, unknown>, scope: string[]) => {
    const store = new InMemoryEventStore();
    let ran = false;
    const tool: ToolImpl = {
      def: { name, description: '', parameters: {} },
      async execute() {
        ran = true;
        return { ok: true, output: 'ran' };
      },
    };
    const broker = new Broker({ root, registry: createRegistry(starterTypes()), store, tools: [tool] });
    const goal = makeGoal({ type: name === 'write_file' ? 'implement' : 'investigate', scope });
    return { result: await broker.execute(goal, { id: 'c', name, args }), ran: () => ran };
  };

  it('refuses a write a link leads out of scope before the tool runs', async () => {
    link('src/lib', '../lib');
    const { result, ran } = await brokered('write_file', { path: 'src/lib/b.ts', content: 'x' }, ['src/']);
    expect(result.ok).toBe(false);
    expect(ran()).toBe(false);
  });

  it('refuses to file an issue when a backlog document it edits is a link out of the worktree', async () => {
    link('docs/issues/index.md', join(base, 'outside/secret.txt'));
    const { result, ran } = await brokered('file_issue', { slug: 'one' }, ['docs/issues/']);
    expect(result.output).toContain('docs/issues/index.md');
    expect(ran()).toBe(false);
  });
});
