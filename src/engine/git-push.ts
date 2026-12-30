/**
 * Sending one commit to one branch of a remote, with a GitHub token as the only
 * credential, and what this checkout knows of the remote's branches afterwards.
 */

import { execFile } from 'node:child_process';

import { NO_REPO_PROGRAMS, runGit } from '../library/repo-git.js';
import { githubRemote, TOKEN_ONLY_ARGS, withGitToken } from './git-askpass.js';
import type { GitTokenSource } from './git-token.js';
import { objectsOnlyRepo, type ObjectsOnlyRepo } from './objects-only-repo.js';

/** Where a push goes, and the git settings it runs under. */
export interface PushTarget {
  /** A remote name or a URL, as `git push` takes it. For a URL, the checkout's own git settings do not count. */
  to: string;
  /** The target as it is reported and recorded; carries no credential. */
  url: string;
  gitArgs: readonly string[];
}

/** The push target for a token: its own repo when it has one, else the checkout's remote. */
export function pushTargetFor(source: Pick<GitTokenSource, 'repo'>, repoRoot: string, remote: string): PushTarget | null {
  if (source.repo !== null) {
    const url = githubRemote(source.repo);
    return { to: url, url, gitArgs: TOKEN_ONLY_ARGS };
  }
  const url = getRemoteUrl(repoRoot, remote);
  return url === null ? null : { to: remote, url, gitArgs: NO_REPO_PROGRAMS };
}

/**
 * Get the URL for a named remote, used for the tool's output and the
 * `branch-pushed` event. A checkout cloned with a token in its URL would put that
 * token in both, so any user part of an HTTP(S) URL is dropped. Returns null if the
 * remote is not configured.
 */
function getRemoteUrl(repoRoot: string, remote: string): string | null {
  try {
    return runGit(repoRoot, ['remote', 'get-url', remote]).trim().replace(/^(https?:\/\/)[^/@]*@/i, '$1');
  } catch {
    return null;
  }
}

/** Run `git push` of one commit to the branch, the token its sole credential. */
export async function pushWithToken(repoRoot: string, sha: string, branch: string, target: PushTarget, token: string): Promise<void> {
  await gitWithToken(repoRoot, target, ['push', target.to, `${sha}:refs/heads/${branch}`], token);
}

/** The commit the remote has the branch at now, or null when it has no such branch. */
export async function remoteHead(repoRoot: string, branch: string, target: PushTarget, token: string): Promise<string | null> {
  const listed = await gitWithToken(repoRoot, target, ['ls-remote', '--refs', target.to, `refs/heads/${branch}`], token);
  return /^([0-9a-f]{40,64})\t/.exec(listed)?.[1] ?? null;
}

/** Whether a push failed because the remote's branch has commits this one does not. */
export function isBehindRemote(err: unknown): boolean {
  return err instanceof Error && /\((?:fetch first|non-fast-forward)\)/.test(err.message);
}

/**
 * Note what the remote now has, as git itself does for a push to a named remote
 * but not for one to a URL. It is how the next push knows what it adds, and how
 * anyone tidying the checkout knows the branch's commits are safe elsewhere.
 */
export function recordPushed(repoRoot: string, sha: string, branch: string, remote: string): void {
  try {
    runGit(repoRoot, ['update-ref', `refs/remotes/${remote}/${branch}`, sha]);
  } catch {
    // The push stands either way.
  }
}

/** What this checkout last knew the remote to have the branch at, or null when it never saw it. */
export function knownRemoteHead(repoRoot: string, branch: string, remote: string): string | null {
  try {
    return runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${branch}^{commit}`]).trim();
  } catch {
    return null;
  }
}

async function gitWithToken(repoRoot: string, target: PushTarget, args: string[], token: string): Promise<string> {
  const apart = target.to === target.url ? objectsOnlyRepo(repoRoot) : null;
  try {
    return await runWithToken(repoRoot, target.gitArgs, args, token, apart);
  } finally {
    apart?.remove();
  }
}

function runWithToken(repoRoot: string, gitArgs: readonly string[], args: string[], token: string, apart: ObjectsOnlyRepo | null): Promise<string> {
  return withGitToken(
    token,
    (env) =>
      new Promise((resolve, reject) => {
        // Git's reasons are read back, so they are asked for in one language.
        const childEnv = { ...env, LC_ALL: 'C', ...(apart === null ? {} : { GIT_DIR: apart.gitDir, GIT_OBJECT_DIRECTORY: apart.objectDir }) };
        execFile('git', [...gitArgs, '-C', repoRoot, ...args], { env: childEnv }, (err, stdout) => {
          // Git's own stderr rides on the message; nothing in it may carry the token out.
          if (err) reject(new Error(`git ${args[0]} failed: ${err.message.replaceAll(token, '***')}`));
          else resolve(stdout);
        });
      }),
  );
}
