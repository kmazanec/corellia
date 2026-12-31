import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CheckContext } from '../../src/contract/goal-type.js';
import {
  scaffoldContractExported,
  scaffoldContractTested,
  scaffoldScriptsGreen,
} from '../../src/library/scaffold-checks.js';
import { scaffoldSpecInput, type ScaffoldSpec } from '../../src/library/scaffold-spec.js';
import { makeGoal } from '../engine/stubs.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const SPEC: ScaffoldSpec = {
  stack: 'TypeScript on Node, node:test',
  contract: { path: 'src/contract.ts', exports: ['Item', 'total'] },
  scripts: { install: 'setup', typecheck: 'typecheck', test: 'test' },
};
const goal = makeGoal({ type: 'scaffold-project', spec: SPEC });

function worktree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'corellia-scaffold-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe('scaffoldSpecInput', () => {
  it('accepts a complete spec, with install optional', () => {
    expect(scaffoldSpecInput(SPEC)).toBeNull();
    expect(scaffoldSpecInput({ ...SPEC, scripts: { typecheck: 'typecheck', test: 'test' } })).toBeNull();
  });

  it.each([
    ['no stack', { ...SPEC, stack: ' ' }, /stack/],
    ['a contract path outside the repo', { ...SPEC, contract: { path: '../x.ts', exports: ['A'] } }, /contract\.path/],
    ['no exports', { ...SPEC, contract: { path: 'x.ts', exports: [] } }, /exports/],
    ['an export that is not a name', { ...SPEC, contract: { path: 'x.ts', exports: ['a b'] } }, /exports/],
    ['no test script', { ...SPEC, scripts: { typecheck: 'typecheck' } }, /scripts/],
  ])('rejects %s', (_label, spec, problem) => {
    expect(scaffoldSpecInput(spec)).toMatch(problem);
  });
});

describe('scaffoldScriptsGreen', () => {
  /** A context whose scripts fail when named in `failing`, recording what ran. */
  function scripted(root: string, declared: string[], failing: string[] = []) {
    const ran: string[] = [];
    const ctx: CheckContext = {
      sandboxRoot: root,
      declaredScriptNames: declared,
      runScript: async (name) => {
        ran.push(name);
        const ok = !failing.includes(name);
        return { ok, exitCode: ok ? 0 : 1, output: `${name} output`, durationMs: 1 };
      },
    };
    return { ctx, ran };
  }
  const manifest = (scripts: Record<string, string>) =>
    worktree({ 'package.json': JSON.stringify({ scripts }) });
  const REAL = { setup: 'npm ci', typecheck: 'tsc --noEmit', test: 'node --test' };
  const DECLARED = ['setup', 'typecheck', 'test'];

  it('runs install, typecheck, then test', async () => {
    const { ctx, ran } = scripted(manifest(REAL), DECLARED);
    expect((await scaffoldScriptsGreen.run(goal, null, ctx)).ok).toBe(true);
    expect(ran).toEqual(['setup', 'typecheck', 'test']);
  });

  it('stops at the first red script', async () => {
    const { ctx, ran } = scripted(manifest(REAL), DECLARED, ['typecheck']);
    const result = await scaffoldScriptsGreen.run(goal, null, ctx);
    expect(result.ok).toBe(false);
    expect(ran).toEqual(['setup', 'typecheck']);
  });

  it('fails on a script the tree does not declare, without running anything', async () => {
    const { ctx, ran } = scripted(manifest(REAL), ['typecheck', 'test']);
    const result = await scaffoldScriptsGreen.run(goal, null, ctx);
    expect(result).toMatchObject({ ok: false, detail: expect.stringContaining('setup') });
    expect(ran).toEqual([]);
  });

  it.each(['true', 'echo "no tests yet"', 'exit 0', ''])('rejects a test script that cannot fail: %j', async (test) => {
    const { ctx, ran } = scripted(manifest({ ...REAL, test }), DECLARED);
    const result = await scaffoldScriptsGreen.run(goal, null, ctx);
    expect(result).toMatchObject({ ok: false, detail: expect.stringContaining('cannot fail: test') });
    expect(ran).toEqual([]);
  });

  it('fails without a sandbox rather than passing unproven', async () => {
    expect((await scaffoldScriptsGreen.run(goal, null, undefined)).ok).toBe(false);
  });
});

describe('scaffoldContractExported', () => {
  const check = (source: string) =>
    scaffoldContractExported.run(goal, null, { sandboxRoot: worktree({ 'src/contract.ts': source }) });

  it.each([
    'export interface Item {}\nexport function total() {}',
    'export type Item = {};\nexport const total = 1;',
    'interface Item {}\nconst total = 1;\nexport { type Item, total };',
    'interface Item {}\nconst sum = 1;\nexport { type Item, sum as total };',
  ])('accepts %j', async (source) => {
    expect((await check(source)).ok).toBe(true);
  });

  it.each([
    'interface Item {}\nexport function total() {}',
    'export interface Items {}\nexport function total() {}',
    '// export interface Item {}\nexport function total() {}',
    '/*\nexport interface Item {}\n*/\nexport function total() {}',
    'interface Item {}\nexport { Item as Thing };\nexport function total() {}',
  ])('names the missing export in %j', async (source) => {
    expect(await check(source)).toMatchObject({ ok: false, detail: expect.stringContaining('export: Item') });
  });

  it('fails when the file is absent', async () => {
    const result = await scaffoldContractExported.run(goal, null, { sandboxRoot: worktree({}) });
    expect(result).toMatchObject({ ok: false, detail: expect.stringContaining('does not exist') });
  });
});

describe('scaffoldContractTested', () => {
  it('needs a test file that uses a contract export', async () => {
    const run = (files: Record<string, string>) =>
      scaffoldContractTested.run(goal, null, { sandboxRoot: worktree(files) });
    expect((await run({ 'src/contract.ts': 'export const total = 1;' })).ok).toBe(false);
    expect((await run({ 'tests/a.test.ts': 'assert(subtotal)' })).ok).toBe(false);
    expect((await run({ 'tests/a.test.ts': 'assert(total([]) === 0)' })).ok).toBe(true);
  });

  it('does not count tests inside ignored dependencies', async () => {
    const root = worktree({ '.gitignore': 'node_modules\n', 'node_modules/x/tests/a.test.js': 'total()' });
    expect((await scaffoldContractTested.run(goal, null, { sandboxRoot: root })).ok).toBe(false);
  });
});
