/**
 * Fetching one branch of a remote into a checkout, with a GitHub token as the only
 * credential, and what git said when it could not.
 */

import { withGitToken } from '../engine/git-askpass.js';
import type { PushTarget } from '../engine/git-push.js';
import { runCommand } from './command.js';

/** How long one fetch may take. */
const FETCH_TIME_LIMIT_MS = 20 * 60_000;

export type Fetched =
  | { is: 'fetched' }
  /** Git was stopped part-way, by its time limit or a shutdown. */
  | { is: 'cut-short' }
  /** The remote has no such branch. */
  | { is: 'gone' }
  /** The remote would not let this token read it. `said` holds no credential. */
  | { is: 'turned-down'; said: string }
  | { is: 'failed'; said: string };

export async function fetchBranch(fetch: {
  /** The arguments that tell git which checkout. */
  checkout: readonly string[];
  cwd: string;
  /** The remote, by name or URL. */
  from: Pick<PushTarget, 'to' | 'gitArgs'>;
  /** A valid branch name: it goes into a refspec. */
  branch: string;
  /** The ref that takes it, whatever the ref held before. */
  into: string;
  token: string | null;
  signal?: AbortSignal | undefined;
}): Promise<Fetched> {
  const { checkout, cwd, from, branch, into, token, signal } = fetch;
  const args = [
    ...checkout,
    ...from.gitArgs,
    // A connection that goes quiet is dropped, and tidying up happens now rather than behind the job's back.
    ...['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60', '-c', 'gc.autoDetach=false'],
    ...['fetch', '--quiet', '--no-tags', '--no-recurse-submodules'],
    ...[from.to, `+refs/heads/${branch}:${into}`],
  ];
  const { code, stderr } = await withGitToken(token, (env) =>
    runCommand('git', args, { env: { ...env, LC_ALL: 'C' }, cwd, timeLimitMs: FETCH_TIME_LIMIT_MS, ...(signal === undefined ? {} : { signal }) }),
  );
  if (code === 0) return { is: 'fetched' };
  if (code === null) return { is: 'cut-short' };
  if (/couldn't find remote ref/i.test(stderr)) return { is: 'gone' };
  const said = lastLine(token === null ? stderr : stderr.replaceAll(token, '***'));
  const isTurnedDown = /Authentication failed|could not read (Username|Password)|repository .*not found|returned error: 40[134]/i.test(stderr);
  return { is: isTurnedDown ? 'turned-down' : 'failed', said };
}

export function lastLine(text: string): string {
  return text.trim().split('\n').at(-1)?.trim() || 'git gave no reason';
}
