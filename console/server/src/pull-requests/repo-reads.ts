/**
 * Asking GitHub about one repo's pull requests, as the App (ADR-066).
 *
 * Tokens are for one repo and can only read. Each kind of question has tokens of
 * its own, because GitHub mints none that ask for a permission the installation
 * has not granted: one that withholds job logs still has everything else read.
 */

import { GITHUB_API, GitHubApiError, githubRequest, RepoTokens } from '../factory.js';
import type { AppRegistry } from '../identity/app-registry.js';
import { readPages } from '../identity/github-access.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';

/** What a question is about, and the permissions it takes. */
const PERMISSIONS = {
  pulls: { pull_requests: 'read', metadata: 'read' },
  checks: { checks: 'read', metadata: 'read' },
  statuses: { statuses: 'read', metadata: 'read' },
  logs: { actions: 'read', metadata: 'read' },
} as const;

export type Subject = keyof typeof PERMISSIONS;

export interface GitHubAccess {
  apps: AppRegistry;
  fetchImpl: typeof fetch;
  now: () => number;
}

/** A job's log can be long to fetch even when only its end is kept. */
const LOG_TIMEOUT_MS = 30_000;

export class PullRequestTokens {
  readonly fetch: typeof fetch;
  readonly #tokens: Record<Subject, RepoTokens>;

  constructor({ apps, fetchImpl, now }: GitHubAccess) {
    this.fetch = fetchImpl;
    const tokens = (subject: Subject) => new RepoTokens({ appKey: () => apps.required(), fetchImpl, now, permissions: PERMISSIONS[subject] });
    this.#tokens = { pulls: tokens('pulls'), checks: tokens('checks'), statuses: tokens('statuses'), logs: tokens('logs') };
  }

  /** A token that can read `subject` on `repo`, or null when the installation does not let the App. */
  async for(subject: Subject, repo: ReadyRepo): Promise<string | null> {
    return (await this.#tokens[subject].tokenFor(repo.installationId, repo))?.token ?? null;
  }
}

/** The questions, about one repo. Null answers mean the App may not ask. Outages throw. */
export class RepoReads {
  readonly #tokens: PullRequestTokens;
  readonly #repo: ReadyRepo;

  constructor(tokens: PullRequestTokens, repo: ReadyRepo) {
    this.#tokens = tokens;
    this.#repo = repo;
  }

  /** What is at `path` under the repo; null also when nothing is. */
  async one<T>(subject: Subject, path: string, operation: string): Promise<T | null> {
    const token = await this.#tokens.for(subject, this.#repo);
    if (token === null) return null;
    try {
      return await githubRequest<T>({ path: this.#at(path), token, operation }, this.#tokens.fetch);
    } catch (err) {
      if (err instanceof GitHubApiError && (err.status === 404 || err.status === 410)) return null;
      throw err;
    }
  }

  /** Every entry of the list at `path`, which GitHub wraps in `member` when that is given. */
  async all<T>(subject: Subject, path: string, member: string | null = null): Promise<T[] | null> {
    const token = await this.#tokens.for(subject, this.#repo);
    return token === null ? null : readPages<T>(this.#at(path), member, token, this.#tokens.fetch);
  }

  /** A GraphQL answer about the repo's pull requests. Errors GitHub reports inside an answer throw like the others. */
  async query<T>(query: string, variables: Record<string, unknown>): Promise<T | null> {
    const token = await this.#tokens.for('pulls', this.#repo);
    if (token === null) return null;
    const [owner, name] = this.#repo.repo.split('/');
    const body = { query, variables: { owner, name, ...variables } };
    const answer = await githubRequest<{ data?: T | null; errors?: unknown[] }>({ method: 'POST', path: '/graphql', token, body, operation: 'query' }, this.#tokens.fetch);
    if (answer.errors !== undefined || !answer.data) throw new Error('GitHub refused a GraphQL query');
    return answer.data;
  }

  /**
   * The log of a GitHub Actions job, unread; null when there is none to be had.
   * GitHub answers with an address in blob storage, which is fetched without the
   * token: it carries its own signature, and the token is nobody else's business.
   */
  async jobLog(jobId: number): Promise<Response | null> {
    const token = await this.#tokens.for('logs', this.#repo);
    if (token === null) return null;
    const signal = AbortSignal.timeout(LOG_TIMEOUT_MS);
    const pointer = await this.#tokens.fetch(`${GITHUB_API}${this.#at(`/actions/jobs/${jobId}/logs`)}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'corellia' },
      redirect: 'manual',
      signal,
    });
    await pointer.body?.cancel();
    const address = pointer.headers.get('location');
    if (pointer.status !== 302 || address === null || !address.startsWith('https://')) return null;
    const log = await this.#tokens.fetch(address, { signal });
    if (log.ok) return log;
    await log.body?.cancel();
    return null;
  }

  #at(path: string): string {
    return `/repos/${this.#repo.repo}${path}`;
  }
}
