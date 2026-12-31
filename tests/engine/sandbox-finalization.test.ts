import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Goal } from '../../src/contract/goal.js';
import type { Report } from '../../src/contract/report.js';
import { pushBranchTool } from '../../src/engine/pr-tools.js';
import { finalizeSandboxedRun } from '../../src/engine/sandbox-finalization.js';
import { openTreeWorktree, type TreeWorktree } from '../../src/engine/worktree.js';
import { commissionFromIssue } from '../../src/listener/issue-commission.js';
import { issueText } from '../listener/issue-fixture.js';
import { makeGoal, MemoryEventStore, textArtifact } from './stubs.js';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  vi.unstubAllEnvs();
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf-8' });
}

function makeTempRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'corellia-finalize-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init'], { cwd: root, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: root, stdio: 'pipe' });
  writeFileSync(join(root, 'README.md'), '# test\n');
  execFileSync('git', ['add', 'README.md'], { cwd: root, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'pipe' });
  return root;
}

async function openWorktree(goalId = 'root'): Promise<{
  repo: string;
  worktree: TreeWorktree;
  store: MemoryEventStore;
}> {
  const repo = makeTempRepo();
  const store = new MemoryEventStore();
  const opened = await openTreeWorktree(repo, goalId, store);
  const worktree: TreeWorktree = {
    ...opened,
    repoRoot: repo,
    goalId,
  };
  return { repo, worktree, store };
}

function report(overrides: Partial<Report> = {}): Report {
  return {
    artifact: textArtifact('done'),
    proof: [],
    lessons: [],
    memoriesUsed: [],
    blockers: [],
    findings: [],
    learned: '',
    ...overrides,
  };
}

describe('sandbox finalization', () => {
  it('preserves the worktree when the run throws before producing a report', async () => {
    const { worktree, store } = await openWorktree('thrown');

    await finalizeSandboxedRun({
      goal: makeGoal({ id: 'thrown' }),
      report: undefined,
      worktree,
      store,
      now: () => 1,
    });

    expect(await store.list({ type: 'worktree-preserved' })).toMatchObject([
      { goalId: 'thrown', reason: 'tree threw before producing a report' },
    ]);
    expect(existsSync(worktree.root)).toBe(true);
  });

  it('preserves the worktree when the report blocks', async () => {
    const { worktree, store } = await openWorktree('blocked');

    await finalizeSandboxedRun({
      goal: makeGoal({ id: 'blocked' }),
      report: report({ blockers: ['scope escaped'] }),
      worktree,
      store,
      now: () => 1,
    });

    expect(await store.list({ type: 'worktree-preserved' })).toMatchObject([
      { goalId: 'blocked', reason: 'tree blocked: scope escaped' },
    ]);
  });

  it('collects a successful worktree', async () => {
    const { worktree, store } = await openWorktree('success');
    writeFileSync(join(worktree.root, 'feature.txt'), 'delivered\n');

    await finalizeSandboxedRun({
      goal: makeGoal({ id: 'success' }),
      report: report(),
      worktree,
      store,
      now: () => 1,
    });

    expect(await store.list({ type: 'worktree-collected' })).toMatchObject([
      { goalId: 'success', commits: [expect.any(String)] },
    ]);
    expect(existsSync(worktree.root)).toBe(false);
  });

  it('collects accepted work even when git cannot list the files it touched', async () => {
    const { worktree, store } = await openWorktree('unlisted');
    writeFileSync(join(worktree.root, 'feature.txt'), 'delivered\n');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());

    await finalizeSandboxedRun({
      goal: makeGoal({ id: 'unlisted' }),
      report: report(),
      worktree: { ...worktree, baseSha: 'f'.repeat(40) },
      store,
      now: () => 1,
    });

    expect(await store.list({ type: 'worktree-collected' })).toHaveLength(1);
    expect(await store.list({ type: 'files-touched' })).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not list the files unlisted touched'));
  });

  it('ships the green subtree on a mixed green/blocked tree (A5 partial delivery)', async () => {
    const { repo, worktree, store } = await openWorktree('mixed');
    // Real green work exists in the worktree (a delivered file).
    writeFileSync(join(worktree.root, 'green.ts'), 'export const shipped = true;\n');

    const blocker = 'module B: step-loop:failed';
    await finalizeSandboxedRun({
      goal: makeGoal({ id: 'mixed', title: 'Deliver modules A–C' }),
      report: report({
        blockers: [blocker],
        partialDelivery: {
          blockedModules: [{ goalId: 'mixed/b', title: 'module B', blocker }],
          childBlockers: [blocker],
        },
      }),
      worktree,
      store,
      now: () => 1,
    });

    // Collected, not preserved: worktree gone, collect event present, no preserve.
    expect(existsSync(worktree.root)).toBe(false);
    expect(await store.list({ type: 'worktree-collected' })).toHaveLength(1);
    expect(await store.list({ type: 'worktree-preserved' })).toHaveLength(0);

    // The partial-delivered event enumerates the blocked module.
    const partial = await store.list({ type: 'partial-delivered' });
    expect(partial).toMatchObject([
      { goalId: 'mixed', blockedModules: [{ goalId: 'mixed/b', title: 'module B', blocker }] },
    ]);

    // The blocked remainder is surfaced in the collect commit body.
    const message = execFileSync('git', ['log', '-1', '--format=%B', worktree.branch], {
      cwd: repo,
      stdio: 'pipe',
      encoding: 'utf-8',
    });
    expect(message).toContain('Partial delivery');
    expect(message).toContain('module B');
  });

  it('preserves an all-blocked tree exactly as before (no green work)', async () => {
    const { worktree, store } = await openWorktree('all-blocked');
    // No files written — nothing green in the worktree.

    const blocker = 'module A: blocked';
    await finalizeSandboxedRun({
      goal: makeGoal({ id: 'all-blocked' }),
      report: report({
        artifact: null,
        blockers: [blocker],
        partialDelivery: {
          blockedModules: [{ goalId: 'all-blocked/a', title: 'module A', blocker }],
          childBlockers: [blocker],
        },
      }),
      worktree,
      store,
      now: () => 1,
    });

    expect(await store.list({ type: 'worktree-preserved' })).toMatchObject([
      { goalId: 'all-blocked', reason: `tree blocked: ${blocker}` },
    ]);
    expect(await store.list({ type: 'partial-delivered' })).toHaveLength(0);
    expect(existsSync(worktree.root)).toBe(true);
  });

  it('preserves when a root-level acceptance blocker rejects the green work', async () => {
    const { worktree, store } = await openWorktree('acc-fail');
    writeFileSync(join(worktree.root, 'green.ts'), 'export const x = 1;\n');

    const childBlocker = 'module B: blocked';
    await finalizeSandboxedRun({
      goal: makeGoal({ id: 'acc-fail' }),
      report: report({
        blockers: [childBlocker, 'Integration eval failed: modules do not compose'],
        partialDelivery: {
          blockedModules: [{ goalId: 'acc-fail/b', title: 'module B', blocker: childBlocker }],
          childBlockers: [childBlocker],
        },
      }),
      worktree,
      store,
      now: () => 1,
    });

    // A root-level failure means the delivered work itself did not pass — preserve.
    expect(await store.list({ type: 'worktree-preserved' })).toHaveLength(1);
    expect(await store.list({ type: 'partial-delivered' })).toHaveLength(0);
    expect(existsSync(worktree.root)).toBe(true);
  });

  it('records a files-touched event marking each file in/out of declared scope (C1)', async () => {
    const { worktree, store } = await openWorktree('scoped');
    // In scope: public/. Out of scope: src/tax/engine.ts (the tiutni failure shape).
    writeFileSync(join(worktree.root, 'public-page.txt'), 'ui\n');
    const srcTax = join(worktree.root, 'src', 'tax');
    execFileSync('mkdir', ['-p', srcTax], { stdio: 'pipe' });
    writeFileSync(join(srcTax, 'engine.ts'), 'export const rate = 1;\n');

    await finalizeSandboxedRun({
      goal: makeGoal({ id: 'scoped', scope: ['public-page.txt'] }),
      report: report(),
      worktree,
      store,
      now: () => 1,
    });

    const touched = await store.list({ type: 'files-touched' });
    expect(touched).toHaveLength(1);
    const files = (touched[0] as { files: { path: string; inScope: boolean }[] }).files;
    const byPath = new Map(files.map((f) => [f.path, f.inScope]));
    expect(byPath.get('public-page.txt')).toBe(true);
    expect(byPath.get('src/tax/engine.ts')).toBe(false);
  });
});

describe('delivering an issue', () => {
  /** A repo that keeps iteration records, commissioned from one of its own issues. */
  async function commissionIssue(): Promise<{ repo: string; worktree: TreeWorktree; store: MemoryEventStore; goal: Goal }> {
    const repo = makeTempRepo();
    const files = {
      'docs/issues/add-widget.md': issueText(),
      'docs/iterations/index.md': '# Iterations\n\n| Dir | Iteration | Status |\n|---|---|---|\n',
      'docs/log.md': '# Log\n',
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(repo, path, '..'), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    git(repo, 'add', '--all');
    git(repo, 'commit', '-m', 'docs');

    const commissioned = await commissionFromIssue(repo, { slug: 'add-widget' });
    if (!commissioned.ok) throw new Error(commissioned.message);
    const goal = makeGoal({ ...commissioned.input, type: 'deliver-intent' });
    const store = new MemoryEventStore();
    await store.append({ type: 'goal-received', at: 1, goalId: goal.id, goal });
    const worktree: TreeWorktree = { ...(await openTreeWorktree(repo, goal.id, store)), repoRoot: repo, goalId: goal.id };
    mkdirSync(join(worktree.root, 'src', 'widget'), { recursive: true });
    mkdirSync(join(worktree.root, 'docs', 'adrs'), { recursive: true });
    writeFileSync(join(worktree.root, 'src', 'widget', 'index.ts'), 'export {};\n');
    writeFileSync(join(worktree.root, 'docs', 'adrs', 'ADR-001-widgets.md'), '# ADR-001: Widgets\n');
    return { repo, worktree, store, goal };
  }

  const now = () => new Date(2026, 5, 27, 12, 0, 0).getTime();
  const record = 'docs/iterations/2026-06-27-12-add-a-widget-tool/index.md';

  it('commits the work, its record, and the resolved issue together', async () => {
    const { repo, worktree, store, goal } = await commissionIssue();
    await finalizeSandboxedRun({ goal, report: report(), worktree, store, now });

    const changed = git(repo, 'show', '--name-status', '--no-renames', '--format=', worktree.branch).trim().split('\n').sort();
    expect(changed).toEqual([
      'A\tdocs/adrs/ADR-001-widgets.md',
      `A\t${record}`,
      'A\tsrc/widget/index.ts',
      'D\tdocs/issues/add-widget.md',
      'M\tdocs/iterations/index.md',
      'M\tdocs/log.md',
    ]);
    expect(git(repo, 'show', `${worktree.branch}:docs/log.md`)).toContain('Decisions: [ADR-001](adrs/ADR-001-widgets.md)');
  });

  it("does not count the delivery's own records among the files the goals touched", async () => {
    const { worktree, store, goal } = await commissionIssue();
    await finalizeSandboxedRun({ goal, report: report(), worktree, store, now });

    const [touched] = await store.list({ type: 'files-touched' });
    expect(touched).toMatchObject({
      files: [
        { path: 'docs/adrs/ADR-001-widgets.md', inScope: false },
        { path: 'src/widget/index.ts', inScope: true },
      ],
    });
  });

  it('brings a branch the run already pushed up to date with the record', async () => {
    const { repo, worktree, store, goal } = await commissionIssue();
    const origin = mkdtempSync(join(tmpdir(), 'corellia-finalize-origin-'));
    cleanups.push(() => rmSync(origin, { recursive: true, force: true }));
    git(origin, 'init', '--bare');
    git(repo, 'remote', 'add', 'origin', origin);
    vi.stubEnv('GITHUB_TOKEN', 'unused-by-a-local-remote');
    const push = pushBranchTool({
      worktreeRoot: worktree.root,
      baseSha: worktree.baseSha,
      branch: worktree.branch,
      treeId: worktree.treeId,
      store,
      repoSlug: 'acme/factory',
      factoryRepoSlug: 'acme/factory',
    });
    const pushBranch = (g: Goal) => push.execute(g, {});
    expect(await pushBranch(goal)).toMatchObject({ ok: true });

    await finalizeSandboxedRun({ goal, report: report(), worktree, store, now, pushBranch });
    expect(git(origin, 'show', `${worktree.branch}:${record}`)).toContain('type: iteration');
  });

  it('pushes nothing for a run that pushed nothing, and collects even when a push throws', async () => {
    const quiet = await commissionIssue();
    const pushBranch = vi.fn(() => Promise.reject(new Error('remote hung up')));
    await finalizeSandboxedRun({ ...quiet, report: report(), now, pushBranch });
    expect(pushBranch).not.toHaveBeenCalled();

    const pushed = await commissionIssue();
    await pushed.store.append({
      type: 'branch-pushed', at: 1, goalId: pushed.goal.id, treeId: pushed.worktree.treeId, branch: pushed.worktree.branch, remote: 'r',
    });
    await finalizeSandboxedRun({ ...pushed, report: report(), now, pushBranch });
    expect(pushBranch).toHaveBeenCalledOnce();
    expect(await pushed.store.list({ type: 'worktree-collected' })).toHaveLength(1);
  });
});
