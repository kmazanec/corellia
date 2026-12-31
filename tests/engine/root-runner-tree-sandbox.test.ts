/**
 * A sandboxed root runs under its commission's declared scripts: the tree's
 * CheckContext names them and runs them against the tree's worktree, while the
 * engine's default sandbox stays unchanged for the next tree. What the tree learned
 * is settled after the root's own gates have had their say.
 *
 * Real tmp git repo (mkdtemp + git init); zero network.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runRootGoal } from '../../src/engine/root-runner.js';
import type { SandboxAssembly, SandboxConfig } from '../../src/engine/assembly.js';
import type { CheckContext } from '../../src/contract/goal-type.js';
import { InMemoryPatternStore } from '../../src/substrate/memory-pattern-store.js';
import { MemoryEventStore, buildRegistry, makeGoal, nonLeafTypeDef } from './stubs.js';
import type { Report } from '../../src/contract/report.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs.length = 0;
});

function repoWithSmokeCheck(): string {
  const dir = mkdtempSync(join(tmpdir(), 'corellia-tree-sandbox-'));
  dirs.push(dir);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test User');
  mkdirSync(join(dir, 'checks'));
  writeFileSync(join(dir, 'checks', 'smoke.mjs'), 'console.log("smoke ok");\n');
  git('add', '.');
  git('commit', '-m', 'init');
  return dir;
}

const emptyReport: Report = {
  artifact: { kind: 'text', text: 'done' },
  proof: [],
  lessons: [],
  memoriesUsed: [],
  blockers: [],
  findings: [],
} as unknown as Report;

describe('runRootGoal — per-tree declared scripts', () => {
  it("runs a commission-declared script through the tree's CheckContext", async () => {
    const repoRoot = repoWithSmokeCheck();
    const sandbox: SandboxConfig = { repoRoot, declaredScripts: {} };
    const goal = makeGoal({ id: 'tree-smoke', declaredScripts: { smoke: 'checks/smoke.mjs' } });
    let ctx: CheckContext | undefined;
    let assembly: SandboxAssembly | undefined;

    await runRootGoal({
      goal,
      sandbox,
      registry: buildRegistry([]),
      store: new MemoryEventStore(),
      now: () => Date.now(),
      setActiveAssembly: (a) => {
        assembly = a ?? assembly;
      },
      runTree: async () => {
        ctx = assembly?.checkContextFor(goal.id);
        const result = await ctx?.runScript?.('smoke');
        expect(result?.ok).toBe(true);
        expect(result?.output).toContain('smoke ok');
        return emptyReport;
      },
    });

    expect(ctx?.declaredScriptNames).toEqual(['smoke']);
    expect(sandbox.declaredScripts).toEqual({});
  });
});

describe('runRootGoal — scope git ignores', () => {
  it('refuses before opening a worktree or running the tree', async () => {
    const repoRoot = repoWithSmokeCheck();
    writeFileSync(join(repoRoot, '.gitignore'), 'out/\n');
    const store = new MemoryEventStore();
    let ran = false;

    const report = await runRootGoal({
      goal: makeGoal({ id: 'ignored', scope: ['src/', 'out/widget/'] }),
      sandbox: { repoRoot, declaredScripts: {} },
      registry: buildRegistry([]),
      store,
      now: () => 1,
      setActiveAssembly: () => {},
      runTree: async () => {
        ran = true;
        return emptyReport;
      },
    });

    expect(ran).toBe(false);
    expect(report.blockers).toEqual([expect.stringContaining('ignored by git: out/widget/')]);
    expect(store.types()).toEqual(['emitted']);
  });
});

describe('runRootGoal — counting the splits a tree used', () => {
  it('counts against the split when the root refuses work its children called finished', async () => {
    const patterns = new InMemoryPatternStore();
    const store = new MemoryEventStore();
    const pattern = 'splitter:production:area-code:text => implement';

    const report = await runRootGoal({
      goal: makeGoal({ id: 'hollow', type: 'splitter', scope: ['src/widget/'] }),
      sandbox: { repoRoot: repoWithSmokeCheck(), declaredScripts: {} },
      registry: buildRegistry([nonLeafTypeDef({ name: 'splitter', kind: 'make' })]),
      store,
      now: () => 1,
      patterns,
      setActiveAssembly: () => {},
      runTree: async (treeState) => {
        treeState.splits.push({ goalId: 'hollow', pattern, delivered: true });
        return emptyReport;
      },
    });

    expect(report.blockers).toEqual([expect.stringContaining('Hollow emit')]);
    expect(await patterns.list()).toMatchObject([{ shape: pattern, successes: 0, failures: 1 }]);
    expect(store.types().at(-1)).toBe('pattern-recorded');
  });
});
