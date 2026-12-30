/**
 * Whose model key an org's jobs run on: the org's own keys, and whether a
 * factory admin lets it use the operator's (ADR-053, ADR-054). An org with
 * neither may still pay for the operator's (ADR-063).
 *
 * A key is sealed for its org and provider before it is stored, and the worker
 * opens it with the same context. It leaves this module only as a request to its
 * provider; everything returned here describes a key without containing it.
 */

import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaJobs, corelliaOrgKeys, corelliaOrgs, type KeyStatus, type ModelProvider } from '../db/schema.js';
import {
  MODEL_PROVIDERS,
  modelKeyChoice,
  modelKeyProblem,
  orgKeyContext,
  readBillingStandings,
  type BillingStanding,
  type ModelKeySource,
  type SecretBox,
} from '../factory.js';
import { checkKey } from './key-check.js';

/** A key its provider accepted this recently is believed without asking again. */
const CHECK_FRESH_MS = 5 * 60_000;

type KeyRow = typeof corelliaOrgKeys.$inferSelect;

/** A stored key, without the key. */
export type StoredKey = Omit<KeyRow, 'keySealed'>;

/** Which model key a job last ran on, as far as it can be named. */
export interface KeyOfJob {
  /** Null until a worker has given the job a key. */
  source: ModelKeySource | null;
  /** The org's key, while the org still has it. */
  key: Pick<StoredKey, 'provider' | 'label' | 'last4'> | null;
  /** Whether the org has replaced or removed that key since. */
  gone: boolean;
}

export type SetKeyResult = { saved: StoredKey } | { problem: 'no-org' | 'unconfirmed' } | { problem: 'refused'; reason: string };

export class ModelKeys {
  readonly #pool: pg.Pool;
  readonly #db: NodePgDatabase;
  readonly #box: SecretBox;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;

  constructor(deps: { pool: pg.Pool; box: SecretBox; fetchImpl: typeof fetch; now: () => number }) {
    this.#pool = deps.pool;
    this.#db = drizzle(deps.pool);
    this.#box = deps.box;
    this.#fetch = deps.fetchImpl;
    this.#now = deps.now;
  }

  async list(orgId: string): Promise<StoredKey[]> {
    return (await this.#rows(orgId)).map(withoutKey);
  }

  /** The key a job's last claim ran on. A key is looked up only among those of the job's own org. */
  async ofJob(jobId: string): Promise<KeyOfJob> {
    const [job] = await this.#db
      .select({ source: corelliaJobs.keySource, keyId: corelliaJobs.keyId, provider: corelliaOrgKeys.provider, label: corelliaOrgKeys.label, last4: corelliaOrgKeys.last4 })
      .from(corelliaJobs)
      .leftJoin(corelliaOrgKeys, and(eq(corelliaOrgKeys.keyId, corelliaJobs.keyId), eq(corelliaOrgKeys.orgId, corelliaJobs.orgId)))
      .where(eq(corelliaJobs.id, jobId));
    if (job === undefined) return { source: null, key: null, gone: false };
    const { source, keyId, provider, label, last4 } = job;
    const key = provider === null || last4 === null ? null : { provider, label, last4 };
    return { source, key, gone: keyId !== null && key === null };
  }

  /** Store `key`, replacing any the org has for `provider`, once the provider has accepted it. */
  async set(orgId: string, provider: ModelProvider, { key, label, by }: { key: string; label: string | null; by: string }): Promise<SetKeyResult> {
    if ((await this.#org(orgId)) === null) return { problem: 'no-org' };
    const status = await checkKey(provider, key, this.#fetch);
    if (status === 'unknown') return { problem: 'unconfirmed' };
    if (status !== 'valid') return { problem: 'refused', reason: `${labelOf(provider)} ${FAULTS[status]}` };

    const now = this.#now();
    const values = {
      keyId: randomUUID(),
      keySealed: this.#box.seal(key, orgKeyContext(orgId, provider)),
      last4: key.slice(-4),
      label,
      setBy: by,
      setAt: now,
      status,
      checkedAt: now,
    };
    const [row] = await this.#db
      .insert(corelliaOrgKeys)
      .values({ orgId, provider, ...values })
      .onConflictDoUpdate({ target: [corelliaOrgKeys.orgId, corelliaOrgKeys.provider], set: values })
      .returning();
    return { saved: withoutKey(row!) };
  }

  /** False when there was no such key. */
  async remove(orgId: string, provider: ModelProvider): Promise<boolean> {
    const removed = await this.#db
      .delete(corelliaOrgKeys)
      .where(and(eq(corelliaOrgKeys.orgId, orgId), eq(corelliaOrgKeys.provider, provider)))
      .returning({ keyId: corelliaOrgKeys.keyId });
    return removed.length > 0;
  }

  /** Let the org's jobs run on the operator's key, or stop letting them. False when there is no such org. */
  async allowHouseKey(orgId: string, allowed: boolean): Promise<boolean> {
    const changed = await this.#db.update(corelliaOrgs).set({ houseKeyAllowed: allowed }).where(eq(corelliaOrgs.id, orgId)).returning({ id: corelliaOrgs.id });
    return changed.length > 0;
  }

  /** Whether the org may use the operator's key, or null when there is no such org. */
  async houseKeyAllowed(orgId: string): Promise<boolean | null> {
    return (await this.#org(orgId))?.houseKeyAllowed ?? null;
  }

  /** Whether the org would be billed for a job that started now. */
  async isBilled(orgId: string): Promise<boolean> {
    const org = await this.#org(orgId);
    if (org === null) return false;
    const choice = modelKeyChoice(org, (await this.#rows(orgId)).map((r) => r.provider));
    return 'billed' in choice && choice.billed !== null;
  }

  /**
   * Why the org's jobs cannot run on any key, and who can fix that, or null when
   * they can. Its keys are checked with their providers again when the last check
   * is old or found a fault, so a key that has since failed or been topped up is
   * seen as it is now. While a provider cannot be asked, its last answer stands.
   */
  async problem(orgId: string): Promise<string | null> {
    const org = await this.#org(orgId);
    if (org === null) return 'the org this repo belongs to is not known to the factory: install the GitHub App again';
    const rows = await this.#rows(orgId);
    const missing = modelKeyProblem(org, rows.map((r) => r.provider));
    if (missing !== null) return missing;
    const faults = await Promise.all(rows.map((row) => this.#faultOf(org.login, row)));
    return faults.find((fault) => fault !== null) ?? null;
  }

  async #faultOf(login: string, row: KeyRow): Promise<string | null> {
    const provider = labelOf(row.provider);
    const fix = `an admin of ${login} can replace it in the org's settings`;
    let status = row.status;
    if (status !== 'valid' || this.#now() - row.checkedAt > CHECK_FRESH_MS) {
      const key = this.#open(row);
      if (key === null) return `${login}'s ${provider} API key can no longer be opened, because the factory's secret key has changed: ${fix}`;
      const answer = await checkKey(row.provider, key, this.#fetch);
      if (answer !== 'unknown') {
        status = answer;
        await this.#recordCheck(row, status);
      }
    }
    return status === 'valid' ? null : `${login}'s ${provider} API key cannot be used, because ${provider} ${FAULTS[status]}: ${fix}`;
  }

  /** Written only to the key that was checked, in case it has been replaced meanwhile. */
  async #recordCheck(row: KeyRow, status: KeyStatus): Promise<void> {
    await this.#db.update(corelliaOrgKeys).set({ status, checkedAt: this.#now() }).where(eq(corelliaOrgKeys.keyId, row.keyId));
  }

  #open(row: KeyRow): string | null {
    try {
      return this.#box.open(row.keySealed, orgKeyContext(row.orgId, row.provider));
    } catch {
      return null;
    }
  }

  async #org(id: string): Promise<{ login: string; houseKeyAllowed: boolean; billing: BillingStanding } | null> {
    const [org] = await this.#db
      .select({ login: corelliaOrgs.login, houseKeyAllowed: corelliaOrgs.houseKeyAllowed })
      .from(corelliaOrgs)
      .where(eq(corelliaOrgs.id, id));
    return org ? { ...org, billing: (await readBillingStandings(this.#pool, [id])).get(id)! } : null;
  }

  #rows(orgId: string): Promise<KeyRow[]> {
    return this.#db.select().from(corelliaOrgKeys).where(eq(corelliaOrgKeys.orgId, orgId)).orderBy(corelliaOrgKeys.provider);
  }
}

/** What each fault means, after the provider's name. */
const FAULTS: Record<Exclude<KeyStatus, 'valid'>, string> = {
  invalid: 'says it is invalid or revoked',
  'out-of-credit': 'says it has no credit left',
  forbidden: 'does not let it call models',
};

const labelOf = (provider: ModelProvider): string => MODEL_PROVIDERS[provider]!.label;

const withoutKey = ({ keySealed: _sealed, ...stored }: KeyRow): StoredKey => stored;
