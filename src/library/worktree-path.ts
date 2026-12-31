/**
 * The path guard: where a repo-relative path really leads. A path comes from a
 * model, a page or a repo, and a link anywhere along it can lead somewhere its
 * text does not say, so containment is judged on the real path. Everything that
 * opens a file by such a path on a tree's behalf asks here first.
 *
 * The answer is true when it is given. A script of the repo's that swaps a
 * directory for a link between this check and the use of its answer is not
 * covered: scripts run as the same user and reach every such file directly.
 */

import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';

/** Directories of installed dependencies, which a tree's worktree links from its clone. */
export const DEPENDENCY_DIRS: readonly string[] = ['node_modules', '.venv'];

export type LocatedPath =
  | {
      ok: true;
      /** Absolute, and free of links up to the part that does not exist yet. */
      full: string;
      /** The same place relative to the worktree, which is what a goal's scope is about. */
      repoPath: string;
    }
  | { ok: false; reason: string };

/**
 * Locate a path to write, or to delete: `link: 'itself'` stops at the last
 * name, because removing a link removes the link and not what it leads to.
 */
export function locateForWrite(root: string, path: string, link: 'followed' | 'itself' = 'followed'): LocatedPath {
  return locate(root, path, link).located;
}

/**
 * Locate a path to read. Besides the worktree, its installed dependencies are
 * readable: they are links the factory made to the clone the worktree is from.
 */
export function locateForRead(root: string, path: string): LocatedPath {
  const { located, real } = locate(root, path, 'followed');
  return !located.ok && real !== null && isInstalledDependency(root, real)
    ? { ok: true, full: real, repoPath: normalize(path) }
    : located;
}

/** The located path and, when it lies outside the worktree, the real path it was refused for. */
function locate(root: string, path: string, link: 'followed' | 'itself'): { located: LocatedPath; real: string | null } {
  const refuse = (reason: string, real: string | null = null): { located: LocatedPath; real: string | null } => ({
    located: { ok: false, reason: `path "${path}" ${reason}` },
    real,
  });
  const named = normalize(path);
  if (path.includes('\0') || isAbsolute(path) || escapes(named)) return refuse('is outside the sandbox root');
  if (touchesGitDir(named)) return refuse("is inside .git, which holds the repo's own state and is never read or written as a file");

  const full = join(root, named);
  const realRoot = realPath(root);
  const real = link === 'followed' ? realPath(full) : realEntry(full);
  if (realRoot === null || real === null) return refuse('is outside the sandbox root: it is a link that leads nowhere');

  const repoPath = relative(realRoot, real);
  if (escapes(repoPath) || isAbsolute(repoPath)) return refuse('is outside the sandbox root: a link leads out of it', real);
  if (touchesGitDir(repoPath)) return refuse('is a link into .git, which is never read or written as a file');
  return { located: { ok: true, full: real, repoPath: repoPath.split(sep).join('/') }, real };
}

/**
 * The real path of the deepest part that exists, with the rest appended: what
 * does not exist cannot be a link. Null for a link whose target is missing,
 * since a write through it would create that target.
 */
function realPath(full: string): string | null {
  if (exists(full)) {
    try {
      return realpathSync(full);
    } catch {
      return null;
    }
  }
  return dirname(full) === full ? full : realEntry(full);
}

function realEntry(full: string): string | null {
  const parent = realPath(dirname(full));
  return parent === null ? null : join(parent, basename(full));
}

/** Whether something has this name, a dangling link included. */
function exists(full: string): boolean {
  try {
    lstatSync(full);
    return true;
  } catch {
    return false;
  }
}

function escapes(path: string): boolean {
  return path === '..' || path.startsWith(`..${sep}`);
}

/** File systems that ignore case open `.git` under any spelling of it. */
function touchesGitDir(path: string): boolean {
  return path.split(sep).some((segment) => segment.toLowerCase() === '.git');
}

/** Whether a real path lies in a dependency directory of the clone that holds this worktree (`<clone>/.corellia/worktrees/<tree>`). */
function isInstalledDependency(root: string, real: string): boolean {
  const worktrees = dirname(realPath(root) ?? root);
  if (basename(worktrees) !== 'worktrees' || basename(dirname(worktrees)) !== '.corellia') return false;
  const inClone = relative(dirname(dirname(worktrees)), real);
  if (escapes(inClone) || touchesGitDir(inClone)) return false;
  return inClone.split(sep).some((segment) => DEPENDENCY_DIRS.includes(segment));
}
