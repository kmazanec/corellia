/**
 * Which repos a queue worker serves and where it works on them, from its
 * environment. A worker is one of two kinds:
 *
 * - pinned: it builds in one checkout somebody made (`CORELLIA_REPO_ROOT`,
 *   default the current directory) and serves the repo keys it is given.
 * - managed: it keeps clones of its own under `CORELLIA_WORKSPACE_ROOT` and
 *   serves registered repos (ADR-064).
 */

import { basename, resolve } from 'node:path';

import { ANY_REPO } from '../contract/jobs.js';
import type { DiskLimits } from '../workspace/eviction.js';

export interface PinnedConfig {
  kind: 'pinned';
  repoRoot: string;
  repos: string[];
}

export interface ManagedConfig {
  kind: 'managed';
  root: string;
  serves: RepoSelection;
  limits: DiskLimits;
}

/** The registered repos a managed worker takes jobs for. */
export interface RepoSelection {
  /** The GitHub owners whose repos it serves, or {@link ANY_REPO} for every owner. */
  owners: string[];
  /** The repos, as `owner/name`, or {@link ANY_REPO} for all of those owners'. */
  repos: string[];
}

const DEFAULT_MAX_CLONES = 20;
const DEFAULT_MIN_FREE_GB = 5;

/**
 * Read the worker's kind and settings. Throws, naming the setting, when they
 * contradict each other or leave a risk unacknowledged.
 *
 * @param originSlug the GitHub slug of a checkout's origin, or null.
 */
export function readWorkerConfig(
  env: Readonly<NodeJS.ProcessEnv>,
  cwd: string,
  originSlug: (repoRoot: string) => string | null,
): PinnedConfig | ManagedConfig {
  // An empty value counts as unset: compose passes `${VAR:-}` through as "".
  const setting = (name: string): string | undefined => env[name] || undefined;
  const root = setting('CORELLIA_WORKSPACE_ROOT');
  const repos = names(setting('CORELLIA_WORKER_REPOS'));

  if (root === undefined) {
    const repoRoot = resolve(cwd, setting('CORELLIA_REPO_ROOT') ?? '.');
    if (repos.includes(ANY_REPO)) {
      throw new Error(
        `CORELLIA_WORKER_REPOS=* needs CORELLIA_WORKSPACE_ROOT: this worker has one checkout (${repoRoot}), and would build every repo's jobs in it`,
      );
    }
    return { kind: 'pinned', repoRoot, repos: repos.length > 0 ? repos : [originSlug(repoRoot) ?? basename(repoRoot)] };
  }

  if (setting('CORELLIA_REPO_ROOT') !== undefined) {
    throw new Error('CORELLIA_REPO_ROOT and CORELLIA_WORKSPACE_ROOT are both set: a worker builds in one checkout or keeps its own clones, not both');
  }
  return {
    kind: 'managed',
    root: resolve(cwd, root),
    serves: selection(repos, names(setting('CORELLIA_WORKER_ORGS'))),
    limits: {
      maxClones: positive('CORELLIA_WORKSPACE_MAX_CLONES', setting('CORELLIA_WORKSPACE_MAX_CLONES'), DEFAULT_MAX_CLONES),
      minFreeBytes: positive('CORELLIA_WORKSPACE_MIN_FREE_GB', setting('CORELLIA_WORKSPACE_MIN_FREE_GB'), DEFAULT_MIN_FREE_GB) * 1024 ** 3,
    },
  };
}

/** The repo keys to take jobs for, out of the registered ones; {@link ANY_REPO} itself when nothing is left out. */
export function reposToServe({ owners, repos }: RepoSelection, registered: readonly string[]): string[] {
  const covers = (names: string[], name: string): boolean =>
    names.includes(ANY_REPO) || names.some((n) => n.toLowerCase() === name.toLowerCase());
  if (owners.includes(ANY_REPO) && repos.includes(ANY_REPO)) return [ANY_REPO];
  return registered.filter((slug) => covers(owners, slug.split('/')[0]!) && covers(repos, slug));
}

/**
 * What a managed worker serves. A repo's scripts can read what else is on the
 * worker, so whose repos share one is the operator's to say: by naming the
 * repos, by naming the owners, or by writing `*` for every owner.
 */
function selection(repos: string[], owners: string[]): RepoSelection {
  const every = repos.length === 0 || repos.includes(ANY_REPO);
  if (every && owners.length === 0) {
    throw new Error(
      'CORELLIA_WORKER_ORGS is needed to serve every registered repo: name the GitHub owners whose repos may share this worker, since a ' +
        "repo's scripts can read the worker's other clones. CORELLIA_WORKER_ORGS=* accepts that for every org in the registry",
    );
  }
  return {
    owners: owners.length === 0 || owners.includes(ANY_REPO) ? [ANY_REPO] : owners,
    repos: every ? [ANY_REPO] : repos,
  };
}

function names(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map((name) => name.trim()).filter(Boolean);
}

function positive(name: string, raw: string | undefined, fallback: number): number {
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a number above zero, not "${raw}"`);
  return value;
}
