/**
 * The one thing the control plane writes on GitHub (ADR-066): a comment on a pull
 * request the factory has stopped working on, saying why and what a person can do.
 *
 * Each one carries a hidden key for its reason, its commit, and what was last tried
 * or asked. It is left when the pull request is stuck and has no such comment from
 * the App yet, so a crash before or after posting neither loses it nor repeats it,
 * and a person who asked for another try hears how that went. Whoever posts one
 * holds a lock while it looks and posts, so that two processes do not both.
 */

import type pg from 'pg';

import { digestOf, FACTORY_COMMENT_MARKER, findSecretValues, githubRequest, MORE_IN_CONSOLE, RepoTokens, type PullRequestRef } from '../factory.js';
import { RateLimited, type RateLimits } from '../identity/rate-limits.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';
import { BackOff } from './back-off.js';
import type { PullRequestReader } from './pull-request-reader.js';
import type { GitHubAccess } from './repo-reads.js';

export interface Stuck {
  /** As everyone who sees the pull request may read it. */
  reason: string;
  headSha: string;
  /** The last revision's job; null when there has been none. */
  after: string | null;
  /** When a person last told the factory to stop or go on; null when nobody has. */
  directedAt: number | null;
}

/** With a hash of the url, the advisory lock on posting to one pull request (arbitrary, fixed). */
const NOTICE_LOCK = 0x636f7237;
const NEXT_STEPS =
  'It looks again whenever something changes here. Someone with write access can also comment `/corellia resume` to ' +
  'have it try again, or say in a review what to do differently. If the money has run out, more can be allowed in the console.';

export class StuckNotices {
  readonly #pool: pg.Pool;
  readonly #reader: Pick<PullRequestReader, 'ownWords'>;
  readonly #fetch: typeof fetch;
  readonly #limits: RateLimits;
  readonly #log: (line: string) => void;
  /** Can write to pull requests, and nothing else. */
  readonly #tokens: RepoTokens;
  readonly #failures: BackOff;
  /** The keys of those this process left, for when GitHub's list is behind. */
  readonly #left = new Set<string>();

  constructor(deps: { pool: pg.Pool; reader: Pick<PullRequestReader, 'ownWords'>; access: GitHubAccess; log: (line: string) => void }) {
    const { apps, fetchImpl, limits, now } = deps.access;
    this.#pool = deps.pool;
    this.#reader = deps.reader;
    this.#fetch = fetchImpl;
    this.#limits = limits;
    this.#log = deps.log;
    this.#tokens = new RepoTokens({ appKey: () => apps.required(), fetchImpl, now, permissions: { pull_requests: 'write', metadata: 'read' } });
    this.#failures = new BackOff(now);
  }

  /**
   * Say on the pull request that it is stuck, unless `own`, what the App has
   * written there, says so already. Gives when to try again; null when that is not
   * needed.
   */
  async leave(repo: ReadyRepo, { url, number }: Pick<PullRequestRef, 'url' | 'number'>, stuck: Stuck, own: readonly string[]): Promise<number | null> {
    const key = keyOf(repo, number, stuck);
    const isLeft = (written: readonly string[]) => this.#left.has(key) || written.some((body) => body.includes(key));
    if (isLeft(own)) return null;
    const until = this.#failures.until(url);
    if (until !== null) return until;
    try {
      await this.#unlessBusy(url, async () => {
        if (!isLeft(await this.#reader.ownWords(repo, number))) await this.#post(repo, number, `${inFull(stuck)}\n${key}`);
        this.#left.add(key);
      });
      this.#failures.succeeded(url);
      return null;
    } catch (err) {
      this.#log(`[console] saying on ${url} that it is stuck failed: ${err instanceof Error ? err.message : 'unknown error'}`);
      return this.#failures.failed(url, err instanceof RateLimited ? err.until : 0);
    }
  }

  async #post(repo: ReadyRepo, number: number, body: string): Promise<void> {
    await this.#limits.keep(repo.installationId, async () => {
      const token = await this.#tokens.tokenFor(repo.installationId, repo);
      if (token === null) throw new Error('the GitHub App may not comment there');
      await githubRequest({ method: 'POST', path: `/repos/${repo.repo}/issues/${number}/comments`, token: token.token, body: { body }, operation: 'comment' }, this.#fetch);
    });
  }

  /** Run `work` unless another process is at it for the same pull request, which then says what there is to say. */
  async #unlessBusy(url: string, work: () => Promise<void>): Promise<void> {
    const lock = [NOTICE_LOCK, url];
    const c = await this.#pool.connect();
    let isLocked = false;
    try {
      isLocked = (await c.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1, hashtext($2)) AS locked', lock)).rows[0]!.locked;
      if (isLocked) await work();
    } finally {
      // The lock is the connection's. One that cannot give it back is closed, which does.
      const isFree = !isLocked || (await c.query('SELECT pg_advisory_unlock($1, hashtext($2))', lock).then(() => true, () => false));
      c.release(!isFree);
    }
  }
}

function keyOf({ repoId }: ReadyRepo, number: number, { reason, headSha, after, directedAt }: Stuck): string {
  return `<!-- corellia:stuck ${digestOf(repoId, String(number), headSha, after ?? '', String(directedAt ?? ''), reason)} -->`;
}

function inFull({ reason }: Stuck): string {
  const mayHoldSecret = findSecretValues(reason).some((match) => match.plausible);
  const said = mayHoldSecret ? `What stopped it may hold a secret value, so it is not said here. ${MORE_IN_CONSOLE}` : reason;
  return `The factory can take this pull request no further without a person.\n\n> ${asPlainText(said)}\n\n${NEXT_STEPS}\n\n${FACTORY_COMMENT_MARKER}`;
}

/** A reason can hold a check's name: shown as it is written, and calling on nobody. */
function asPlainText(text: string): string {
  return text.replace(/[\\`*_{}[\]<>#|~&!]/g, '\\$&').replaceAll('@', '@<!-- -->');
}
