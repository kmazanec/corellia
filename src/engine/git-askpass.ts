/**
 * Handing git a GitHub token for one command (ADR-012, ADR-053).
 *
 * The token goes through GIT_ASKPASS: a small helper script git runs when it
 * wants a credential. A token in the remote URL would show in `git remote -v`,
 * in reflogs, and in `.git/config`, and one in an argument would show in `ps`.
 * The helper is written to the temp directory readable by this user only, and
 * deleted when the command ends, however it ends. It answers for GitHub alone: a
 * repo's git config can send a command elsewhere, and the token does not follow.
 */

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NO_REPO_PROGRAMS } from '../library/repo-git.js';
import { scrubEnv } from './scrub-env.js';

/**
 * Settings for a command that carries a job's token. Hooks run as children that
 * could ask the helper for the token, and a credential helper could answer in
 * the token's place or store it, so neither runs.
 */
export const TOKEN_ONLY_ARGS: readonly string[] = [...NO_REPO_PROGRAMS, '-c', 'credential.helper='];

/** The address a GitHub repo (`owner/name`) is fetched from and pushed to. Carries no credential. */
export function githubRemote(repo: string): string {
  return `https://github.com/${repo}.git`;
}

/**
 * Run one git command with `token` as its only credential, or with none. `run`
 * gets the environment to give the child: this process's, less every secret,
 * and set never to prompt.
 */
export async function withGitToken<T>(token: string | null, run: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const env: NodeJS.ProcessEnv = {
    ...scrubEnv(),
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: 'ssh -oBatchMode=yes',
  };
  if (token === null) return run(env);

  const helper = writeAskpassHelper(token, githubOrigin(env));
  try {
    return await run({ ...env, GIT_ASKPASS: helper });
  } finally {
    try {
      unlinkSync(helper);
    } catch {
      // Already gone.
    }
  }
}

/** Where git finds GitHub. The user's own settings can name another place, as for a mirror; those of the repo at hand do not count. */
function githubOrigin(env: NodeJS.ProcessEnv): string {
  const url = execFileSync('git', ['ls-remote', '--get-url', githubRemote('')], { env: { ...env, GIT_DIR: '/dev/null' }, encoding: 'utf8' });
  return /^https?:\/\/[\w.:-]+(?=\/)/.exec(url)?.[0] ?? 'https://github.com';
}

/**
 * Git runs the helper once per prompt, with the prompt as its argument. The
 * username is `x-access-token`, which GitHub expects beside an installation
 * token and accepts beside any other; the password is the token.
 *
 * A password is asked for as `Password for '<scheme>://<user>@<host>[/<path>]': `, with
 * the user as it was given. So one that could be taken for more than a user is refused.
 */
function writeAskpassHelper(token: string, origin: string): string {
  const path = join(tmpdir(), `corellia-askpass-${randomBytes(8).toString('hex')}.sh`);
  // A GitHub token is an alphanumeric opaque string; quoting it keeps the
  // script well formed if one ever is not.
  const quoted = `'${token.replace(/'/g, "'\\''")}'`;
  const [scheme, host] = origin.split('://');
  const script = `#!/bin/sh
case "$1" in
  "Username for "*) echo x-access-token; exit ;;
  *@*@*) exit 1 ;;
esac
user=\${1#"Password for '${scheme}://"}
user=\${user%%@*}
case "$user" in *[!A-Za-z0-9_-]*) exit 1 ;; esac
case "$1" in
  "Password for '${scheme}://$user@${host}': " | "Password for '${scheme}://$user@${host}/"*) printf '%s\\n' ${quoted} ;;
  *) exit 1 ;;
esac
`;
  writeFileSync(path, script, { mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}
