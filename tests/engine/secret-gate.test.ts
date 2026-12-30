import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ToolImpl } from '../../src/contract/tool.js';
import { scanDiffForProcessLanguage } from '../../src/engine/process-clean.js';
import { applyRootEmissionGate } from '../../src/engine/root-emission-gate.js';
import { secretGatedPush, secretValueRefusal } from '../../src/engine/secret-gate.js';
import { summarizeToolArgs } from '../../src/engine/tool-call-summary.js';
import { noSecretValues } from '../../src/library/secret-diff.js';
import { buildRegistry, leafTypeDef, makeGoal, MemoryEventStore, textArtifact } from './stubs.js';

// Built from parts, so this file does not carry a real-shaped token itself.
const VALUE = ['q7VdRz', 'M2xKp9', 'TbW4sL', 'c8NfJh'].join('');
const LEAK = `export const apiKey = '${VALUE}';\n`;

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', encoding: 'utf-8' }).trim();
}

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function commit(root: string, message: string): string {
  git(root, 'add', '--all');
  git(root, 'commit', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

function repoWith(files: Record<string, string>): { root: string; baseSha: string } {
  const root = mkdtempSync(join(tmpdir(), 'corellia-secret-gate-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  git(root, 'init');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test User');
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  return { root, baseSha: commit(root, 'init') };
}

function countingPush(): { tool: ToolImpl; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    tool: {
      def: { name: 'push_branch', description: 'Push.', parameters: { type: 'object', properties: {} } },
      async execute() {
        calls++;
        return { ok: true, output: 'pushed' };
      },
    },
  };
}

describe('secret-value gate on push', () => {
  it('refuses an untracked leak before anything is committed or pushed', async () => {
    const tree = repoWith({ 'README.md': '# app\n' });
    write(tree.root, 'src/client.ts', `// client\n${LEAK}`);
    const push = countingPush();

    const result = await secretGatedPush(push.tool, tree).execute(makeGoal({}), {});

    expect(result.ok).toBe(false);
    expect(result.output).toContain('push_branch: secret-value gate rejected the diff');
    expect(result.output).toContain('src/client.ts:2: secret assignment');
    expect(result.output).not.toContain(VALUE);
    expect(push.calls()).toBe(0);
    expect(git(tree.root, 'rev-parse', 'HEAD')).toBe(tree.baseSha);
  });

  it('passes a value that was in the repo before the tree, even when its line moves', async () => {
    const tree = repoWith({ 'src/legacy.ts': LEAK });
    write(tree.root, 'src/legacy.ts', '');
    write(tree.root, 'src/config.ts', `export const config = {\n  ${LEAK.replace('export const ', '')}};\n`);
    const push = countingPush();

    await expect(secretGatedPush(push.tool, tree).execute(makeGoal({}), {})).resolves.toEqual({
      ok: true,
      output: 'pushed',
    });
  });

  it('refuses a value that a later round removed, because history still carries it', () => {
    const tree = repoWith({ 'README.md': '# app\n' });
    write(tree.root, 'src/client.ts', LEAK);
    const leaked = commit(tree.root, 'round 0');
    write(tree.root, 'src/client.ts', 'export const apiKey = process.env.API_KEY;\n');
    commit(tree.root, 'round 1');

    const refusal = secretValueRefusal(tree);
    expect(refusal).toContain(`src/client.ts:1: secret assignment (in commit ${leaked.slice(0, 8)})`);
    expect(refusal).toContain('Rotate it');
  });

  it('is not hidden from by a .gitattributes entry that calls the file binary', () => {
    const tree = repoWith({ 'README.md': '# app\n' });
    write(tree.root, '.gitattributes', '*.ts binary\n');
    write(tree.root, 'src/client.ts', LEAK);
    expect(secretValueRefusal(tree)).toContain('src/client.ts:1');
  });

  it('reads a repo that ignores its installed dependencies, and leaves them unread', () => {
    const tree = repoWith({ '.gitignore': 'node_modules\n', 'package.json': '{}\n' });
    write(tree.root, 'node_modules/dep/index.js', LEAK);
    expect(secretValueRefusal(tree)).toBeNull();

    write(tree.root, 'src/client.ts', LEAK);
    expect(secretValueRefusal(tree)).toContain('src/client.ts:1');
  });

  it('refuses when git cannot produce the diff', () => {
    const tree = repoWith({ 'README.md': '# app\n' });
    expect(secretValueRefusal({ root: tree.root, baseSha: 'f'.repeat(40) })).toContain('could not read the diff');
  });
});

describe('secret-value gate at root emission', () => {
  const registry = buildRegistry([leafTypeDef({ name: 'implement', kind: 'make' })]);
  const clean = {
    artifact: textArtifact('done'),
    proof: [],
    lessons: [],
    memoriesUsed: [],
    blockers: [],
    findings: [],
    learned: '',
  };

  it('blocks a tree that never pushes, and no event carries the value', async () => {
    const tree = repoWith({ 'README.md': '# app\n' });
    write(tree.root, 'src/client.ts', LEAK);
    const store = new MemoryEventStore();

    const gated = await applyRootEmissionGate({
      goal: makeGoal({ type: 'implement', scope: ['src/'] }),
      report: clean,
      worktree: tree,
      registry,
      store,
      now: () => 1,
    });

    expect(gated.blockers[0]).toContain('src/client.ts:1: secret assignment');
    const events = await store.list();
    expect(events.map((event) => event.type)).toEqual(['blocked']);
    expect(JSON.stringify({ events, gated })).not.toContain(VALUE);
  });

  it('holds back a partial delivery whose green part leaks', async () => {
    const tree = repoWith({ 'README.md': '# app\n' });
    write(tree.root, 'src/client.ts', LEAK);
    const partial = {
      ...clean,
      blockers: ['module B failed'],
      partialDelivery: {
        blockedModules: [{ goalId: 'b', title: 'module B', blocker: 'module B failed' }],
        childBlockers: ['module B failed'],
      },
    };

    const gated = await applyRootEmissionGate({
      goal: makeGoal({ type: 'implement', scope: ['src/'] }),
      report: partial,
      worktree: tree,
      registry,
      store: new MemoryEventStore(),
      now: () => 1,
    });

    expect(gated.blockers).toHaveLength(2);
    expect(gated.blockers[0]).toContain('secret-value gate');
  });
});

describe('no-secret-values leaf check', () => {
  it("fails on a leak in the leaf's scope with a prescription, and ignores a sibling's", async () => {
    const tree = repoWith({ 'README.md': '# app\n' });
    write(tree.root, 'src/a/client.ts', LEAK);

    const own = await noSecretValues.run(makeGoal({ scope: ['src/a/'] }), null, { sandboxRoot: tree.root });
    expect(own.ok).toBe(false);
    expect(own.prescription).toContain('src/a/client.ts:1');
    expect(own.prescription).toContain('environment variable name');

    const sibling = await noSecretValues.run(makeGoal({ scope: ['src/b/'] }), null, { sandboxRoot: tree.root });
    expect(sibling.ok).toBe(true);
  });

  it('reads the artifact itself when there is no worktree', async () => {
    const result = await noSecretValues.run(
      makeGoal({}),
      { kind: 'files', files: [{ path: 'src/client.ts', content: LEAK }] },
    );
    expect(result.ok).toBe(false);
    expect(result.detail).not.toContain(VALUE);
  });
});

describe('texts that quote what a leaf wrote', () => {
  it('masks a value in a process-clean offense and in a tool-call summary', () => {
    const offending = scanDiffForProcessLanguage(`+++ b/src/x.ts\n+const corelliaToken = '${VALUE}';`);
    expect(offending.ok).toBe(false);
    expect(JSON.stringify(offending)).not.toContain(VALUE);

    const summary = summarizeToolArgs({ command: `API_KEY=${VALUE} npm test` });
    expect(summary).toEqual({ command: 'API_KEY=[secret assignment withheld] npm test' });
  });
});
