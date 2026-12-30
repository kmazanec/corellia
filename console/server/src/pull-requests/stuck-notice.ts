/**
 * The one thing the control plane writes on GitHub (ADR-066): a comment on a pull
 * request the factory has stopped working on, saying why and what a person can do.
 *
 * Each one carries a hidden key for its reason, its commit, and what was last tried
 * or asked. It is left when the pull request is stuck and has no such comment from
 * the App yet, so a crash before or after posting neither loses it nor repeats it,
 * and a person who asked for another try hears how that went.
 */

import { digestOf, FACTORY_COMMENT_MARKER, githubRequest, RepoTokens } from '../factory.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';
import type { GitHubAccess } from './repo-reads.js';

export interface Stuck {
  reason: string;
  headSha: string;
  /** The last revision's job; null when there has been none. */
  after: string | null;
  /** When a person last told the factory to stop or go on; null when nobody has. */
  directedAt: number | null;
}

const NEXT_STEPS =
  'It looks again whenever something changes here. Someone with write access can also comment `/corellia resume` to ' +
  'have it try again, or say in a review what to do differently. If the money has run out, more can be allowed in the console.';

export class StuckNotices {
  readonly #fetch: typeof fetch;
  /** Can write to pull requests, and nothing else. */
  readonly #tokens: RepoTokens;
  /** The keys of those this process left, for when GitHub's list is behind. */
  readonly #left = new Set<string>();

  constructor({ apps, fetchImpl, now }: GitHubAccess) {
    this.#fetch = fetchImpl;
    this.#tokens = new RepoTokens({ appKey: () => apps.required(), fetchImpl, now, permissions: { pull_requests: 'write', metadata: 'read' } });
  }

  /** Say on pull request `number` that it is stuck, unless `own`, what the App has written there, says so already. */
  async leave(repo: ReadyRepo, number: number, { reason, headSha, after, directedAt }: Stuck, own: readonly string[]): Promise<void> {
    const key = `<!-- corellia:stuck ${digestOf(repo.repoId, String(number), headSha, after ?? '', String(directedAt ?? ''), reason)} -->`;
    if (this.#left.has(key) || own.some((body) => body.includes(key))) return;
    const token = await this.#tokens.tokenFor(repo.installationId, repo);
    if (token === null) return;
    const body = `The factory can take this pull request no further without a person.\n\n> ${asPlainText(reason)}\n\n${NEXT_STEPS}\n\n${FACTORY_COMMENT_MARKER}\n${key}`;
    await githubRequest({ method: 'POST', path: `/repos/${repo.repo}/issues/${number}/comments`, token: token.token, body: { body }, operation: 'comment' }, this.#fetch);
    this.#left.add(key);
  }
}

/** A reason can hold a check's name or a job's error: shown as they are written, and calling on nobody. */
function asPlainText(text: string): string {
  return text.replace(/[\\`*_{}[\]<>#|~&!]/g, '\\$&').replaceAll('@', '@<!-- -->');
}
