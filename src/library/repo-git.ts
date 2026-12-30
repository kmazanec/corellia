/**
 * How the factory runs git in a repo it works on.
 *
 * A repo's hooks and git config can name programs for git to run, and its own
 * scripts can rewrite both. So hooks do not run, nor does a file-system monitor,
 * and what is left (a filter, a signing program) starts without the engine's
 * credentials. What a repo wants checked before a commit or a push belongs in
 * its declared scripts, which the factory runs, bounds and records (ADR-016).
 */

import { execFileSync } from 'node:child_process';

/** Settings for any git command the factory runs in a repo, given before the command. */
export const NO_REPO_PROGRAMS: readonly string[] = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/** Large enough for any reviewable diff. A larger one throws, it is not cut short. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

/** The environment git gets: what it needs to start and find its config, to name and sign a commit, and to fetch an object a partial clone lacks. */
const PASSED_ON = [
  'PATH', 'HOME', 'XDG_CONFIG_HOME', 'TMPDIR', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM',
  'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GNUPGHOME', 'SSH_AUTH_SOCK',
  'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'GIT_SSL_CAINFO', 'SSL_CERT_FILE',
];

export interface GitOptions {
  input?: string;
  indexFile?: string;
  /** Where objects are found and put, when that is not the repo's own store. */
  objectDir?: string;
}

/**
 * Run one git command in `root` and return its stdout. Throws when git fails, so
 * an answer that never came is not taken for an empty one.
 */
export function runGit(root: string, args: readonly string[], options: GitOptions = {}): string {
  return execFileSync('git', ['-C', root, ...NO_REPO_PROGRAMS, '-c', 'core.quotePath=false', ...args], {
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    input: options.input ?? '',
    maxBuffer: MAX_OUTPUT_BYTES,
    env: {
      ...Object.fromEntries(PASSED_ON.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
      LC_ALL: 'C',
      // Read the commits a push would send, not ones a replacement ref or a graft shows in their place.
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_GRAFT_FILE: '/dev/null/none',
      ...(options.indexFile !== undefined ? { GIT_INDEX_FILE: options.indexFile } : {}),
      ...(options.objectDir !== undefined ? { GIT_OBJECT_DIRECTORY: options.objectDir } : {}),
    },
  });
}

/** The paths a git command lists with `-z`: exact names, never quoted and never split. */
export function gitPaths(root: string, command: string, ...args: string[]): string[] {
  return runGit(root, [command, '-z', ...args]).split('\0').filter(Boolean);
}

/** Whether `of` has everything `ancestor` has. False too when the repo does not have one of them. */
export function isAncestor(root: string, ancestor: string, of: string): boolean {
  try {
    runGit(root, ['merge-base', '--is-ancestor', ancestor, of]);
    return true;
  } catch {
    return false;
  }
}
