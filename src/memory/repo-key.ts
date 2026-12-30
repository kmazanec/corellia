/**
 * The names project memory and knowledge artifacts are filed under: which repo a
 * fact is about. Several repos can share one log, and what is true of one is not
 * evidence about another.
 */

import { execFileSync } from 'node:child_process';
import { basename, dirname, resolve } from 'node:path';

const known = new Map<string, string>();

/**
 * `owner/name` from the origin remote, or the repo directory's name when there is
 * no remote. Undefined when the path is not a git repo. Every checkout of one
 * repo gets the same key, worktrees included.
 */
export function repoKey(repoRoot: string | undefined): string | undefined {
  if (repoRoot === undefined || repoRoot.length === 0) return undefined;
  const key = known.get(repoRoot) ?? deriveRepoKey(repoRoot);
  if (key !== undefined) known.set(repoRoot, key);
  return key;
}

function deriveRepoKey(repoRoot: string): string | undefined {
  const commonDir = git(repoRoot, 'rev-parse', '--git-common-dir');
  if (commonDir === undefined) return undefined;
  return originName(repoRoot) ?? basename(dirname(resolve(repoRoot, commonDir)));
}

/** `owner/name` from the origin remote; undefined when there is none, or it is a local directory. */
function originName(repoRoot: string): string | undefined {
  const remote = git(repoRoot, 'remote', 'get-url', 'origin');
  return remote === undefined ? undefined : remoteName(remote);
}

const filed = new Map<string, string>();

/**
 * What a repo's knowledge artifacts are filed under: {@link repoKey}, with the
 * repo's first commit after a name that is only a directory's. Knowledge is read
 * back as a statement about the code, so two repos that happen to sit in
 * directories of one name must not share it. A path with no history to tell it
 * by stands for itself.
 */
export function knowledgeKey(repoRoot: string): string {
  const key = filed.get(repoRoot) ?? deriveKnowledgeKey(repoRoot);
  if (key === undefined) return repoRoot;
  filed.set(repoRoot, key);
  return key;
}

function deriveKnowledgeKey(repoRoot: string): string | undefined {
  const origin = originName(repoRoot);
  if (origin !== undefined) return origin;
  const name = repoKey(repoRoot);
  const first = git(repoRoot, 'rev-list', '--max-parents=0', 'HEAD')?.split('\n').at(-1);
  return name === undefined || first === undefined ? undefined : `${name}#${first.slice(0, 12)}`;
}

/**
 * The last two path segments of a hosted remote. Only the path is read, so
 * credentials written into a remote URL never become part of a key. A remote that
 * is a local directory names no host and gives no key.
 */
export function remoteName(remote: string): string | undefined {
  const path = hostedPath(remote);
  if (path === undefined) return undefined;
  const segments = path.replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter((segment) => segment.length > 0);
  return segments.length === 0 ? undefined : segments.slice(-2).join('/').toLowerCase();
}

function hostedPath(remote: string): string | undefined {
  if (/^(?:https?|ssh|git):\/\//i.test(remote)) {
    try {
      return new URL(remote).pathname;
    } catch {
      return undefined;
    }
  }
  return /^[^/\s]+@[^/\s:]+:(.+)$/.exec(remote)?.[1];
}

function git(repoRoot: string, ...args: string[]): string | undefined {
  try {
    const out = execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.trim() || undefined;
  } catch {
    return undefined;
  }
}
