/**
 * What GitHub says about one repo an installation covers, asked as the App.
 *
 * Each question mints a token that can read that one repo's metadata and
 * nothing else, then lists what the token reaches. GitHub refuses to mint it for
 * a repo outside the installation, so the answer is about the installation and
 * not about the repo being public. Asking by GitHub's id finds a repo under
 * whatever name it has now.
 */

import { GitHubApiError, githubRequest, signAppJwt } from '../factory.js';
import type { AppRegistry } from '../identity/app-registry.js';

export interface RepoFacts {
  /** GitHub's id, which a rename or transfer does not change. */
  githubId: string;
  /** `owner/name` as GitHub spells it now. */
  slug: string;
  defaultBranch: string;
  /** The language most of the repo is written in, when GitHub knows. */
  language: string | null;
}

/** GitHub could not be asked, so nothing is known either way. */
export class GitHubUnavailable extends Error {
  constructor(cause: unknown) {
    super('GitHub could not be asked about a repo', { cause });
    this.name = 'GitHubUnavailable';
  }
}

export class GitHubRepos {
  readonly #apps: AppRegistry;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;

  constructor(deps: { apps: AppRegistry; fetchImpl: typeof fetch; now: () => number }) {
    this.#apps = deps.apps;
    this.#fetch = deps.fetchImpl;
    this.#now = deps.now;
  }

  /** The installation's repo called `name`, or null when it covers none. */
  byName(installationId: number, name: string): Promise<RepoFacts | null> {
    return this.#read(installationId, { repositories: [name] });
  }

  /** The repo with this GitHub id, or null when the installation does not cover it. */
  byId(installationId: number, githubId: string): Promise<RepoFacts | null> {
    return this.#read(installationId, { repository_ids: [Number(githubId)] });
  }

  async #read(installationId: number, which: { repositories: [string] } | { repository_ids: [number] }): Promise<RepoFacts | null> {
    const app = await this.#apps.current();
    if (app === null) return null;
    try {
      const { token } = await githubRequest<{ token: string }>(
        {
          method: 'POST',
          path: `/app/installations/${installationId}/access_tokens`,
          token: signAppJwt(app, this.#now()),
          body: { ...which, permissions: { metadata: 'read' } },
          operation: 'mint a token to read a repo',
        },
        this.#fetch,
      );
      const { repositories } = await githubRequest<{ repositories: { id: number; full_name: string; default_branch: string; language: string | null }[] }>(
        { path: '/installation/repositories', token, operation: 'read a repo' },
        this.#fetch,
      );
      const [found] = repositories;
      if (found === undefined) return null;
      return { githubId: String(found.id), slug: found.full_name, defaultBranch: found.default_branch, language: found.language ?? null };
    } catch (err) {
      if (isNotCovered(err)) return null;
      throw new GitHubUnavailable(err);
    }
  }
}

/** Uninstalled (404), a repo outside the installation (422), or a suspended installation (403). Any other refusal proves nothing. */
function isNotCovered(err: unknown): boolean {
  if (!(err instanceof GitHubApiError)) return false;
  return err.status === 404 || err.status === 422 || (err.status === 403 && /suspended/i.test(err.message));
}
