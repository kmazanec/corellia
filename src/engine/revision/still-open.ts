/**
 * Whether a pull request is still there to be revised (ADR-066). While a revision is
 * at work somebody can merge it, close it, or tell the factory to leave it alone, and
 * from then on nothing of the revision's goes onto it.
 *
 * GitHub is asked by the repo's present name and the number, so this is also what
 * says that a pull request opened before its repo was renamed is this one.
 */

import type { EventStore } from '../../contract/events.js';
import type { PullRequestRef } from '../../contract/pull-request.js';
import type { GitTokenSource } from '../git-token.js';
import type { FetchTransport } from '../pr-tools.js';

const TIME_LIMIT_MS = 30_000;

/** Why nothing may go onto it now. When it is `over`, waiting changes nothing. */
export interface NotNow {
  over: boolean;
  because: string;
}

export async function whyNotNow(
  pullRequest: PullRequestRef,
  known: { store: EventStore; /** `owner/name`. */ repo: string; gitToken: GitTokenSource; fetchTransport: FetchTransport },
): Promise<NotNow | null> {
  const { url, number, branch } = pullRequest;
  if (await isStopped(pullRequest, known.store)) return { over: true, because: `somebody told the factory to leave ${url} alone` };

  const credential = await known.gitToken.token();
  if (!credential.ok) return { over: false, because: credential.reason };
  const { token } = credential;
  let answer: { status: number; ok: boolean; body: unknown };
  try {
    const response = await known.fetchTransport(`https://api.github.com/repos/${known.repo}/pulls/${number}`, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(TIME_LIMIT_MS),
    });
    answer = { status: response.status, ok: response.ok, body: await response.json().catch(() => null) };
  } catch (err) {
    return { over: false, because: `GitHub could not be asked whether ${url} is still open: ${messageOf(err).replaceAll(token, '***')}` };
  }
  if (answer.status === 404) return { over: true, because: `${known.repo} has no pull request #${number} that the factory can see` };
  if (!answer.ok) return { over: false, because: `GitHub answered ${answer.status} when asked whether ${url} is still open` };

  const { state, merged, head } = (answer.body ?? {}) as { state?: unknown; merged?: unknown; head?: { ref?: unknown } };
  if (head?.ref !== branch) return { over: true, because: `pull request #${number} of ${known.repo} is not from ${branch}` };
  if (state !== 'open') return { over: true, because: `${url} has been ${merged === true ? 'merged' : 'closed'}` };
  return null;
}

/** Whether the last thing anybody told the factory to do about it was to stop. */
async function isStopped({ openedBy, url }: PullRequestRef, store: EventStore): Promise<boolean> {
  const directed = (await store.list({ goalId: openedBy, type: 'pr-directed' })).filter((e) => e.type === 'pr-directed' && e.url === url);
  const last = directed.at(-1);
  return last?.type === 'pr-directed' && last.action === 'stop';
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
