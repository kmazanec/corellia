/**
 * Resolves a job's credentials from the control plane's database (ADR-053).
 *
 * A job that belongs to an org gets a GitHub token for its own repo and the
 * model key its org runs on, or a {@link CredentialRefusal} saying what is
 * missing. A job with no org belongs to a single-operator queue and runs on the
 * worker's own environment.
 */

import type pg from 'pg';

import type { CredentialProvider, GitCredential, JobCredentials } from '../contract/credentials.js';
import type { JobRecord } from '../contract/jobs.js';
import type { GitHubAppKey } from './github-app.js';
import { chooseModelKey } from './model-key.js';
import { CredentialRefusal } from './refusal.js';
import { RepoTokens, type RepoTokensOptions } from './repo-tokens.js';
import { SealedStore, type OrgRecord } from './sealed-store.js';
import type { SecretBox } from './secret-box.js';

export interface PgCredentialProviderOptions extends Omit<RepoTokensOptions, 'appKey'> {
  pool: pg.Pool;
  /** Null on a host without `CORELLIA_SECRET_KEY`. */
  box: SecretBox | null;
  /** The App key given in the host's environment, which wins over the stored one (ADR-012). */
  hostAppKey: GitHubAppKey | null;
  /** The operator's model keys by env name, for orgs allowed to use them. */
  houseKeys: Readonly<Record<string, string>>;
}

export class PgCredentialProvider implements CredentialProvider {
  readonly #store: SealedStore;
  readonly #tokens: RepoTokens;
  readonly #hostAppKey: GitHubAppKey | null;
  readonly #houseKeys: Readonly<Record<string, string>>;

  constructor({ pool, box, hostAppKey, houseKeys, ...tokens }: PgCredentialProviderOptions) {
    this.#store = new SealedStore(pool, box);
    this.#hostAppKey = hostAppKey;
    this.#houseKeys = houseKeys;
    this.#tokens = new RepoTokens({ ...tokens, appKey: () => this.#appKey() });
  }

  async forJob(job: JobRecord): Promise<JobCredentials> {
    if (job.orgId === null) return { git: null, model: null };

    const org = await this.#store.org(job.orgId);
    if (org === null) {
      throw new CredentialRefusal(`the org this job belongs to (${job.orgId}) is not known to the factory: install the GitHub App again`);
    }
    assertInstalledFor(org, job.repo);
    const model = chooseModelKey(org, await this.#store.modelKeys(org), this.#houseKeys);
    const git = await this.#tokens.tokenFor(org.installationId, job.repo);
    if (git === null) {
      throw new CredentialRefusal(
        `the GitHub App has no access to ${job.repo}: add the repo to ${org.login}'s installation on GitHub, and accept any permissions it asks for`,
      );
    }
    return { git, model };
  }

  async gitFor(job: JobRecord): Promise<GitCredential | null> {
    const org = job.orgId === null ? null : await this.#store.org(job.orgId);
    if (org === null || !isInstalled(org) || !ownsRepo(org, job.repo)) return null;
    return this.#tokens.tokenFor(org.installationId, job.repo);
  }

  async #appKey(): Promise<GitHubAppKey> {
    const key = this.#hostAppKey ?? (await this.#store.appKey());
    if (key === null) {
      throw new CredentialRefusal('the factory has no GitHub App: create one in the console, or set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY');
    }
    return key;
  }
}

function assertInstalledFor(org: OrgRecord, repo: string): void {
  if (!isInstalled(org)) {
    throw new CredentialRefusal(`the GitHub App is ${org.status} for ${org.login}: restore the installation on GitHub`);
  }
  if (!ownsRepo(org, repo)) {
    throw new CredentialRefusal(`${repo} does not belong to ${org.login}, so ${org.login}'s installation cannot act on it`);
  }
}

function isInstalled(org: OrgRecord): boolean {
  return org.status !== 'suspended' && org.status !== 'uninstalled';
}

/**
 * An installation covers one account's repos, and a token request names a repo
 * without its owner. Unchecked, `other/app` would get a token for `acme/app`.
 */
function ownsRepo(org: OrgRecord, repo: string): boolean {
  const [owner, name, ...rest] = repo.split('/');
  return owner?.toLowerCase() === org.login.toLowerCase() && name !== undefined && name !== '' && rest.length === 0;
}
