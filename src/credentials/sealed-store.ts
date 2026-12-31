/**
 * The control plane's rows a job's credentials depend on, read and opened.
 *
 * The console writes these tables (`src/substrate/control-plane-schema.ts`);
 * this is the worker's read side. Sealed columns are opened here and nowhere
 * else, and only when a job needs them.
 */

import type pg from 'pg';

import { readBillingStandings, type BillingStanding } from './billing-standing.js';
import type { GitHubAppKey } from './github-app.js';
import { CredentialRefusal } from './refusal.js';
import { SECRET_KEY_ENV, type SecretBox } from './secret-box.js';

export interface OrgRecord {
  /** The GitHub account id, as text. */
  id: string;
  login: string;
  installationId: number;
  /** `pending`, `active`, `suspended`, or `uninstalled`. */
  status: string;
  /** A factory admin lets this org's jobs run on the operator's model key, free of charge. */
  houseKeyAllowed: boolean;
  billing: BillingStanding;
}

/** One of an org's own model keys, opened. */
export interface OrgModelKey {
  /** A name in `MODEL_PROVIDERS`. */
  provider: string;
  keyId: string;
  key: string;
}

/** What an org's model key is sealed for: this org, this provider, nowhere else. */
export const orgKeyContext = (orgId: string, provider: string): string => `org-key:${orgId}:${provider}`;

export class SealedStore {
  readonly #pool: pg.Pool;
  readonly #box: SecretBox | null;

  /** `box` is null on a host without `CORELLIA_SECRET_KEY`: rows read, sealed values refuse. */
  constructor(pool: pg.Pool, box: SecretBox | null) {
    this.#pool = pool;
    this.#box = box;
  }

  async org(id: string): Promise<OrgRecord | null> {
    const { rows } = await this.#pool.query<{
      id: string;
      login: string;
      installation_id: string;
      status: string;
      house_key_allowed: boolean;
    }>('SELECT id, login, installation_id, status, house_key_allowed FROM corellia_orgs WHERE id = $1', [id]);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      login: row.login,
      installationId: Number(row.installation_id),
      status: row.status,
      houseKeyAllowed: row.house_key_allowed,
      billing: (await readBillingStandings(this.#pool, [id])).get(id)!,
    };
  }

  async modelKeys(org: OrgRecord): Promise<OrgModelKey[]> {
    const { rows } = await this.#pool.query<{ provider: string; key_id: string; key_sealed: string }>(
      'SELECT provider, key_id, key_sealed FROM corellia_org_keys WHERE org_id = $1 ORDER BY provider',
      [org.id],
    );
    return rows.map((row) => ({
      provider: row.provider,
      keyId: row.key_id,
      key: this.#open(row.key_sealed, orgKeyContext(org.id, row.provider), `${org.login}'s ${row.provider} API key`),
    }));
  }

  /** The key of the App this deployment registered, or null when it has none on record. */
  async appKey(): Promise<GitHubAppKey | null> {
    const { rows } = await this.#pool.query<{ app_id: string; private_key_sealed: string }>(
      'SELECT app_id, private_key_sealed FROM corellia_github_app WHERE id = 1',
    );
    const row = rows[0];
    if (!row) return null;
    return {
      appId: row.app_id,
      privateKey: this.#open(row.private_key_sealed, 'github-app:private-key', "the GitHub App's private key"),
    };
  }

  #open(sealed: string, context: string, what: string): string {
    if (this.#box === null) {
      throw new CredentialRefusal(`${what} is stored encrypted, and this worker has no ${SECRET_KEY_ENV} to open it with: set it on the worker's host`);
    }
    let value: string;
    try {
      value = this.#box.open(sealed, context).trim();
    } catch {
      throw new CredentialRefusal(`${what} could not be opened: ${SECRET_KEY_ENV} on this worker's host is not the key it was stored under`);
    }
    if (value === '') throw new CredentialRefusal(`${what} is stored empty: save it again`);
    return value;
  }
}
