/**
 * The App's installations, asked of GitHub as the App itself.
 *
 * This is the source of truth for which accounts the factory serves. Webhooks
 * make it prompt; listing keeps it right on a host GitHub cannot reach.
 */

import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { corelliaOrgs, type AccountType, type OrgStatus } from '../db/schema.js';
import { GitHubApiError, githubRequest, signAppJwt } from '../factory.js';
import type { AppRegistry } from './app-registry.js';
import { parseInstallation, readPages, type GitHubInstallation, type Installation } from './github-access.js';
import { markMissingUninstalled, recordInstallation, setInstallationStatus } from './org-records.js';
import { parseRepoSlug, repoKey } from './repo-slug.js';

export interface Org {
  id: string;
  login: string;
  accountType: AccountType;
  status: OrgStatus;
  installationId: number;
  /** Whether a factory admin lets its jobs run on the operator's model key. */
  houseKeyAllowed: boolean;
}

export class Installations {
  readonly #db: NodePgDatabase;
  readonly #apps: AppRegistry;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #syncing: Promise<void> | null = null;
  #syncedAt = 0;

  constructor(deps: { db: NodePgDatabase; apps: AppRegistry; fetchImpl: typeof fetch; now: () => number }) {
    this.#db = deps.db;
    this.#apps = deps.apps;
    this.#fetch = deps.fetchImpl;
    this.#now = deps.now;
  }

  /** Every org the App has been installed on, as last recorded. */
  list(): Promise<Org[]> {
    return this.#db
      .select({
        id: corelliaOrgs.id,
        login: corelliaOrgs.login,
        accountType: corelliaOrgs.accountType,
        status: corelliaOrgs.status,
        installationId: corelliaOrgs.installationId,
        houseKeyAllowed: corelliaOrgs.houseKeyAllowed,
      })
      .from(corelliaOrgs)
      .orderBy(corelliaOrgs.login);
  }

  /** Bring every org's standing up to date with GitHub, unless that was done within `maxAgeMs`. */
  sync(maxAgeMs = 0): Promise<void> {
    if (maxAgeMs > 0 && this.#now() - this.#syncedAt < maxAgeMs) return Promise.resolve();
    this.#syncing ??= this.#listAndRecord().finally(() => {
      this.#syncing = null;
    });
    return this.#syncing;
  }

  /** Re-read one installation. One GitHub no longer has is recorded as uninstalled. */
  async refresh(installationId: number): Promise<void> {
    const readAt = this.#now();
    const found = await this.#ask(`/app/installations/${installationId}`);
    if (found === null) await setInstallationStatus(this.#db, installationId, 'uninstalled', this.#now());
    else await recordInstallation(this.#db, found, readAt);
  }

  /**
   * The org whose installation covers `repo` right now, or null when none does.
   * GitHub follows renames, so an answer about a repo under another account is
   * not an answer about this one.
   */
  async covering(repo: string): Promise<Org | null> {
    const slug = parseRepoSlug(repo);
    if (slug === null) return null;
    const readAt = this.#now();
    const found = await this.#ask(`/repos/${slug.owner}/${slug.name}/installation`);
    if (found === null || repoKey(found.login) !== repoKey(slug.owner)) return null;
    await recordInstallation(this.#db, found, readAt);
    const [org] = await this.#db.select().from(corelliaOrgs).where(eq(corelliaOrgs.id, found.orgId));
    return org ?? null;
  }

  /** Record a standing GitHub reported but could not be asked about. Only ever takes access away. */
  async restrict(installationId: number, status: Exclude<OrgStatus, 'active'>): Promise<void> {
    await setInstallationStatus(this.#db, installationId, status, this.#now());
  }

  async #listAndRecord(): Promise<void> {
    const app = await this.#apps.current();
    if (app === null) return;
    const readAt = this.#now();
    const raw = await readPages<GitHubInstallation>('/app/installations', null, signAppJwt(app, readAt), this.#fetch);
    const found = raw.map(parseInstallation).filter((i) => i !== null);
    for (const installation of found) await recordInstallation(this.#db, installation, readAt);
    await markMissingUninstalled(this.#db, found.map((i) => i.installationId), readAt);
    this.#syncedAt = readAt;
  }

  async #ask(path: string): Promise<Installation | null> {
    const app = await this.#apps.current();
    if (app === null) return null;
    try {
      const raw = await githubRequest<GitHubInstallation>({ path, token: signAppJwt(app, this.#now()), operation: 'read an installation' }, this.#fetch);
      return parseInstallation(raw);
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) return null;
      throw err;
    }
  }
}
