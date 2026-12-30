/**
 * Looks at the commit a tree started from, to tell what the tree broke from what was
 * already broken. A declared script gets a checkout of its own beside the tree's,
 * with the same dependencies and environment, and the checkout is removed as soon as
 * it has run. A file is read out of git.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalize } from 'node:path/posix';
import type { CheckContext } from '../contract/goal-type.js';
import type { ScriptResult } from '../contract/tool.js';
import { runGit } from '../library/repo-git.js';
import { createScriptRunner, type DeclaredScripts, type ScriptRunner } from '../library/script-runner.js';
import { repoEnv } from './scrub-env.js';
import { holdArgs, releaseTree } from './tree-hold.js';
import { linkInstalledDependencies, type TreeWorktree } from './worktree.js';

const SUFFIX = '-base';

/** Whether a worktree path is one of these checkouts: a tree's name, which ends in its hash and attempt, and the suffix. */
export function isBaseCheckout(path: string): boolean {
  return /-[0-9a-f]{8}(?:-\d+)?-base$/.test(path);
}

/**
 * Run each script at most once per tree. Resolves to null when there is nothing
 * to compare with: the script did not exist at the base, or no checkout could be made.
 */
export function createBaseScriptRunner(params: {
  worktree: TreeWorktree;
  declaredScripts: DeclaredScripts;
  /** Wraps the runner that does the work, so its runs are recorded like any other. */
  logged: (runner: ScriptRunner) => ScriptRunner;
  timeLimitMs: number;
  now: () => number;
}): (name: string) => Promise<ScriptResult | null> {
  const runs = new Map<string, Promise<ScriptResult | null>>();
  return (name) => {
    const known = runs.get(name);
    if (known !== undefined) return known;
    const run = runAtBase(params, name);
    runs.set(name, run);
    return run;
  };
}

async function runAtBase(
  params: Parameters<typeof createBaseScriptRunner>[0],
  name: string,
): Promise<ScriptResult | null> {
  const { worktree, declaredScripts, timeLimitMs, now } = params;
  const entryPoint = declaredScripts[name];
  if (entryPoint === undefined) return null;
  const root = `${worktree.root}${SUFFIX}`;
  try {
    runGit(worktree.repoRoot, ['worktree', 'add', ...holdArgs(now() + timeLimitMs), '--detach', root, worktree.baseSha]);
  } catch {
    return null;
  }
  try {
    if (!existsAt(root, entryPoint)) return null;
    linkInstalledDependencies(worktree.repoRoot, root);
    const scripts = createScriptRunner(root, declaredScripts, repoEnv());
    // Recorded under a name that says where it ran.
    const recorded = params.logged({ run: (_label, target, limitMs) => scripts.run(name, target, limitMs) });
    const label = `${name} (at base ${worktree.baseSha.slice(0, 7)})`;
    return withTreePaths(await recorded.run(label, undefined, timeLimitMs), worktree.treeId);
  } finally {
    remove(worktree.repoRoot, root);
  }
}

/** Reads files as they were at the base. See {@link CheckContext.fileAtBase}. */
export function createBaseFileReader(worktree: Pick<TreeWorktree, 'root' | 'baseSha'>): NonNullable<CheckContext['fileAtBase']> {
  return (file) => {
    const path = normalize(file).replace(/\/$/, '');
    try {
      const [entry = ''] = runGit(worktree.root, ['ls-tree', worktree.baseSha, '--', `:(literal)${path}`]).split('\n');
      if (entry === '') return null;
      return / tree /.test(entry.split('\t')[0]!) ? '' : runGit(worktree.root, ['cat-file', 'blob', `${worktree.baseSha}:${path}`]);
    } catch {
      return undefined;
    }
  };
}

function existsAt(root: string, entryPoint: string): boolean {
  if (entryPoint.startsWith('npm-script:')) {
    try {
      const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as { scripts?: Record<string, string> };
      return manifest.scripts?.[entryPoint.slice('npm-script:'.length)] !== undefined;
    } catch {
      return false;
    }
  }
  if (entryPoint.startsWith('make:')) {
    return ['GNUmakefile', 'makefile', 'Makefile'].some((file) => existsSync(join(root, file)));
  }
  return existsSync(join(root, entryPoint));
}

/** The output as the tree's own checkout would have printed it. */
function withTreePaths(result: ScriptResult, treeId: string): ScriptResult {
  const rename = (text: string): string => text.replaceAll(`${treeId}${SUFFIX}`, treeId);
  return { ...result, output: rename(result.output), fullOutput: rename(result.fullOutput) };
}

function remove(repoRoot: string, root: string): void {
  releaseTree(repoRoot, root);
  try {
    runGit(repoRoot, ['worktree', 'remove', '--force', root]);
  } catch {
    // The reaper removes it at the start of a later run.
  }
}
