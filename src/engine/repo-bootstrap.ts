/**
 * The first commit: the one step that takes an empty directory to a repo a tree
 * can branch from. A worktree forks from HEAD, so a target with no commits has
 * nothing to fork.
 *
 * The step is destructive when aimed wrongly — a repo initialised in a mistyped
 * path or nested inside another repo is hard to notice and hard to undo — so it
 * creates no directory, and refuses any target that is not plainly empty and
 * free-standing.
 *
 * The commit is deterministic: fixed content, identity, and date, so every
 * bootstrapped repo starts at the same {@link FIRST_COMMIT_SHA}. That is what
 * lets a retry recognise its own earlier bootstrap, and lets the decide path
 * recognise a repo that has no project in it yet, without a marker file.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NO_REPO_PROGRAMS } from '../library/repo-git.js';

/** The commit every bootstrapped repo starts at. Changes only with the constants below. */
export const FIRST_COMMIT_SHA = '09e626850284b7e7cfc398d424c8d4304ebc9af3';

const DEFAULT_BRANCH = 'main';
const COMMIT_MESSAGE = 'chore: initial commit';
const COMMIT_DATE = '2000-01-01T00:00:00Z';
const IDENTITY = { name: 'Corellia', email: 'corellia@localhost' };

/**
 * Local env files are ignored from the first commit, before any code exists to
 * read them. Dependency dirs carry no trailing slash: a tree's worktree links
 * them in as symlinks, which a directory-only pattern does not match.
 */
const GITIGNORE = [
  'node_modules',
  '.venv',
  '__pycache__/',
  'dist/',
  'coverage/',
  '*.log',
  '.env',
  '.env.*',
  '!.env.example',
  '',
].join('\n');

/** The object id git expects as "this ref does not exist yet". */
const NO_COMMIT = '0'.repeat(40);

/**
 * Give the empty directory (or commit-less repo) at `path` its first commit.
 * Returns `created: false` when the target already sits at that commit, so a
 * retried commission carries on from its own earlier bootstrap.
 *
 * @throws When the path is missing, is not a directory, is inside another repo,
 *   has files in it, or already has commits. Nothing is written in any of these
 *   cases.
 */
export function bootstrapRepo(path: string): { created: boolean } {
  const root = resolveTarget(path);
  if (existsSync(join(root, '.git'))) {
    if (alreadyBootstrapped(root)) return { created: false };
    assertEmpty(root);
  } else {
    assertEmpty(root);
    git(root, ['init', '--quiet', '--template=', '--object-format=sha1', `--initial-branch=${DEFAULT_BRANCH}`]);
  }
  writeFirstCommit(root);
  return { created: true };
}

function refuse(path: string, reason: string): never {
  throw new Error(`Greenfield bootstrap refused for "${path}": ${reason}`);
}

/** The real path of a target that exists, is a directory, and is not inside another repo. */
function resolveTarget(path: string): string {
  if (!existsSync(path)) {
    refuse(path, 'the directory does not exist. Create it first if the path is right.');
  }
  if (!statSync(path).isDirectory()) refuse(path, 'it is not a directory.');
  const root = realpathSync(path);
  const outer = enclosingRepo(dirname(root));
  if (outer !== null) refuse(path, `it is inside another git repository (${outer}).`);
  return root;
}

/**
 * The nearest directory at or above `dir` that holds a `.git` entry. Read from
 * the filesystem rather than from git, which reports "not a repository" for a
 * repo it merely declines to open (e.g. one owned by another user).
 */
function enclosingRepo(dir: string): string | null {
  if (existsSync(join(dir, '.git'))) return dir;
  const parent = dirname(dir);
  return parent === dir ? null : enclosingRepo(parent);
}

/** True at {@link FIRST_COMMIT_SHA}, false with no history at all; any other history refuses. */
function alreadyBootstrapped(root: string): boolean {
  if (!lstatSync(join(root, '.git')).isDirectory()) {
    refuse(root, 'its .git is a link to another repository (a linked worktree or submodule).');
  }
  const head = headCommit(root);
  if (head === FIRST_COMMIT_SHA) return true;
  if (head !== null) {
    refuse(root, 'it already has commits. Commission it without the greenfield flag.');
  }
  if (git(root, ['for-each-ref', '--count=1']) !== '') {
    refuse(root, 'it has no commit checked out but has other branches or tags.');
  }
  if (git(root, ['ls-files', '--cached']) !== '') refuse(root, 'it has staged files.');
  return false;
}

function assertEmpty(root: string): void {
  const entries = readdirSync(root).filter((name) => name !== '.git').sort();
  if (entries.length === 0) return;
  const shown = entries.slice(0, 5).join(', ') + (entries.length > 5 ? ', …' : '');
  refuse(root, `the directory is not empty (${shown}).`);
}

/** The checked-out commit, or null on a branch with no commits yet. */
function headCommit(root: string): string | null {
  // Fails loudly on a repo git will not open, so that is never read as "no commits".
  git(root, ['rev-parse', '--git-dir']);
  try {
    return git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  } catch {
    return null;
  }
}

/**
 * Build the commit from plumbing commands, which run no hooks and apply no
 * signing, templates, or line-ending conversion from the operator's git config.
 * The ref update names the expected old value, so it can only ever create the
 * branch, never move one that appeared in the meantime.
 */
function writeFirstCommit(root: string): void {
  const blob = git(root, ['hash-object', '-w', '--stdin'], GITIGNORE);
  const tree = git(root, ['mktree'], `100644 blob ${blob}\t.gitignore\n`);
  const commit = git(root, ['-c', 'i18n.commitEncoding=UTF-8', 'commit-tree', tree], COMMIT_MESSAGE);
  if (commit !== FIRST_COMMIT_SHA) {
    refuse(root, `its first commit would be ${commit}, not ${FIRST_COMMIT_SHA}; the repo must use the sha1 object format.`);
  }
  git(root, ['update-ref', 'HEAD', commit, NO_COMMIT]);
  git(root, ['read-tree', 'HEAD']);
  git(root, ['checkout-index', '--', '.gitignore']);
  ensureIdentity(root);
}

/** Trees commit as the repo's git identity; set one for this repo only when none resolves. */
function ensureIdentity(root: string): void {
  for (const [key, value] of Object.entries(IDENTITY)) {
    try {
      git(root, ['config', '--get', `user.${key}`]);
    } catch {
      git(root, ['config', '--local', `user.${key}`, value]);
    }
  }
}

/**
 * Run git in `root` with an allow-listed environment: the toolchain and the
 * operator's config still resolve, while inherited secrets and `GIT_*` overrides
 * (which could aim these commands at a different repo) do not.
 */
function git(root: string, args: string[], input?: string): string {
  const env: NodeJS.ProcessEnv = {
    GIT_AUTHOR_NAME: IDENTITY.name,
    GIT_AUTHOR_EMAIL: IDENTITY.email,
    GIT_AUTHOR_DATE: COMMIT_DATE,
    GIT_COMMITTER_NAME: IDENTITY.name,
    GIT_COMMITTER_EMAIL: IDENTITY.email,
    GIT_COMMITTER_DATE: COMMIT_DATE,
  };
  for (const name of ['PATH', 'HOME', 'XDG_CONFIG_HOME']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return execFileSync('git', ['-C', root, ...NO_REPO_PROGRAMS, ...args], {
    env,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    input: input ?? '',
  }).trim();
}
