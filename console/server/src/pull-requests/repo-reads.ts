/**
 * Asking GitHub about one repo's pull requests, as the App (ADR-066).
 *
 * Tokens are for one repo and can only read. Each kind of question has tokens of
 * its own, because GitHub mints none that ask for a permission the installation
 * has not granted: one that withholds GitHub Actions still has everything else read.
 */

import { GITHUB_API, GitHubApiError, githubRequest, RepoTokens } from '../factory.js';
import type { AppRegistry } from '../identity/app-registry.js';
import { eachPage } from '../identity/github-access.js';
import type { RateLimits } from '../identity/rate-limits.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';

/** What a question is about, and the permissions it takes. */
const PERMISSIONS = {
  pulls: { pull_requests: 'read', metadata: 'read' },
  checks: { checks: 'read', metadata: 'read' },
  statuses: { statuses: 'read', metadata: 'read' },
  actions: { actions: 'read', metadata: 'read' },
  contents: { contents: 'read', metadata: 'read' },
} as const;

export type Subject = keyof typeof PERMISSIONS;

export interface GitHubAccess {
  apps: AppRegistry;
  fetchImpl: typeof fetch;
  /** Shared by everything that asks as the same App. */
  limits: RateLimits;
  now: () => number;
}

/** A job's log can be long to fetch even when only its end is kept. */
const LOG_TIMEOUT_MS = 30_000;

export class PullRequestTokens {
  readonly fetch: typeof fetch;
  readonly limits: RateLimits;
  readonly #tokens: Record<Subject, RepoTokens>;

  constructor({ apps, fetchImpl, limits, now }: GitHubAccess) {
    this.fetch = fetchImpl;
    this.limits = limits;
    const tokens = (subject: Subject) => new RepoTokens({ appKey: () => apps.required(), fetchImpl, now, permissions: PERMISSIONS[subject] });
    this.#tokens = { pulls: tokens('pulls'), checks: tokens('checks'), statuses: tokens('statuses'), actions: tokens('actions'), contents: tokens('contents') };
  }

  /** A token that can read `subject` on `repo`, or null when the installation does not let the App. */
  async for(subject: Subject, repo: ReadyRepo): Promise<string | null> {
    return (await this.#tokens[subject].tokenFor(repo.installationId, repo))?.token ?? null;
  }
}

/** The questions, about one repo. Null answers mean the App may not ask. Outages throw, and so does having asked too much. */
export class RepoReads {
  readonly #tokens: PullRequestTokens;
  readonly #repo: ReadyRepo;

  constructor(tokens: PullRequestTokens, repo: ReadyRepo) {
    this.#tokens = tokens;
    this.#repo = repo;
  }

  /** What is at `path` under the repo; null also when nothing is. */
  one<T>(subject: Subject, path: string, operation: string): Promise<T | null> {
    return this.#ask(subject, async (token) => {
      try {
        return await githubRequest<T>({ path: this.#at(path), token, operation }, this.#tokens.fetch);
      } catch (err) {
        if (err instanceof GitHubApiError && (err.status === 404 || err.status === 410)) return null;
        throw err;
      }
    });
  }

  /** Every entry of the list at `path`, which GitHub wraps in `member` when that is given. */
  async all<T>(subject: Subject, path: string, member: string | null = null): Promise<T[] | null> {
    const entries: T[] = [];
    return (await this.each<T>(subject, path, member, (page) => void entries.push(...page))) ? entries : null;
  }

  /** Give `take` the list at `path` page by page. False when the App may not ask. */
  async each<T>(subject: Subject, path: string, member: string | null, take: (page: T[]) => void | Promise<void>): Promise<boolean> {
    const read = await this.#ask(subject, async (token) => {
      await eachPage<T>(this.#at(path), member, token, this.#tokens.fetch, take);
      return true;
    });
    return read ?? false;
  }

  /** A GraphQL answer about the repo's pull requests. Errors GitHub reports inside an answer throw like the others. */
  query<T>(query: string, variables: Record<string, unknown>): Promise<T | null> {
    const [owner, name] = this.#repo.repo.split('/');
    const body = { query, variables: { owner, name, ...variables } };
    return this.#ask('pulls', async (token) => {
      const answer = await githubRequest<{ data?: T | null; errors?: unknown[] }>({ method: 'POST', path: '/graphql', token, body, operation: 'query' }, this.#tokens.fetch);
      if (answer.errors !== undefined || !answer.data) throw new Error('GitHub refused a GraphQL query');
      return answer.data;
    });
  }

  /**
   * The log of a GitHub Actions job, unread; null when there is none to be had.
   * GitHub answers with an address in blob storage, which is fetched without the
   * token: it carries its own signature, and the token is nobody else's business.
   */
  jobLog(jobId: number): Promise<Response | null> {
    return this.#ask('actions', (token) => this.#fetchLog(jobId, token));
  }

  async #fetchLog(jobId: number, token: string): Promise<Response | null> {
    const signal = AbortSignal.timeout(LOG_TIMEOUT_MS);
    const pointer = await this.#tokens.fetch(`${GITHUB_API}${this.#at(`/actions/jobs/${jobId}/logs`)}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'corellia' },
      redirect: 'manual',
      signal,
    });
    await pointer.body?.cancel();
    if (pointer.status === 404 || pointer.status === 410) return null;
    const address = pointer.headers.get('location');
    if (pointer.status !== 302 || address === null || !address.startsWith('https://')) throw new GitHubApiError(pointer.status, 'read a job log', 'no address for it');
    const log = await this.#tokens.fetch(address, { signal });
    if (log.ok) return log;
    await log.body?.cancel();
    return null;
  }

  /** Ask with a token for `subject`, or not at all when there is none to be had. */
  #ask<T>(subject: Subject, ask: (token: string) => Promise<T>): Promise<T | null> {
    return this.#tokens.limits.keep(this.#repo.installationId, async () => {
      const token = await this.#tokens.for(subject, this.#repo);
      return token === null ? null : ask(token);
    });
  }

  #at(path: string): string {
    return `/repos/${this.#repo.repo}${path}`;
  }
}
