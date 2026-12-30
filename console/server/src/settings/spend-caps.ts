/**
 * What an org's jobs may spend in a calendar month (ADR-063): the caps its
 * admins set, the limit a factory admin sets on its use of the operator's key,
 * and what has been spent against them. The queue enforces caps when it hands a
 * job out; this module sets them, shows them, and says up front when a
 * commission could never start.
 */

import { and, eq } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaOrgs, corelliaSpendCaps, type CapScope } from '../db/schema.js';
import { capProblem, readOrgBudgets, toMicros, withoutReservations, type CommissionInput, type OrgBudget } from '../factory.js';

type Client = pg.ClientBase | pg.Pool;

/**
 * Why a commission could not start even with nothing else running, or null when
 * it could. One that only has to wait for running jobs is queued, and the queue
 * says what it is waiting for.
 */
export async function unfundable(
  c: Client,
  { orgId, commissionedBy, input }: { orgId: string; commissionedBy: string | null; input: Pick<CommissionInput, 'spendCeilingUsd'> },
  now: number,
): Promise<string | null> {
  return capProblem({ commissionedBy, attempts: 0, input }, withoutReservations(await budgetOf(c, orgId, now)));
}

async function budgetOf(c: Client, orgId: string, now: number): Promise<OrgBudget> {
  return (await readOrgBudgets(c, [orgId], now)).get(orgId)!;
}

export interface CapChange {
  /** Null lifts the cap. */
  capUsd: number | null;
  by: string;
}

export class SpendCaps {
  readonly #pool: pg.Pool;
  readonly #db: NodePgDatabase;
  readonly #now: () => number;

  constructor({ pool, now }: { pool: pg.Pool; now: () => number }) {
    this.#pool = pool;
    this.#db = drizzle(pool);
    this.#now = now;
  }

  /** The org's caps and spend this month, or null when there is no such org. */
  async budget(orgId: string): Promise<OrgBudget | null> {
    return (await this.#exists(orgId)) ? this.#budget(orgId) : null;
  }

  /** Cap everything the org's jobs spend. Here and below, false when there is no such org. */
  capOrg(orgId: string, change: CapChange): Promise<boolean> {
    return this.#set(orgId, 'org', '', change);
  }

  /** Cap what one person's commissions spend, within the org. */
  capUser(orgId: string, login: string, change: CapChange): Promise<boolean> {
    return this.#set(orgId, 'user', login.toLowerCase(), change);
  }

  /** Limit what the org spends on the operator's key, at the provider's price. */
  capHouse(orgId: string, change: CapChange): Promise<boolean> {
    return this.#set(orgId, 'house', '', change);
  }

  /** {@link unfundable}, now. */
  commissionProblem(orgId: string, commissionedBy: string | null, input: Pick<CommissionInput, 'spendCeilingUsd'>): Promise<string | null> {
    return unfundable(this.#pool, { orgId, commissionedBy, input }, this.#now());
  }

  #budget(orgId: string): Promise<OrgBudget> {
    return budgetOf(this.#pool, orgId, this.#now());
  }

  async #set(orgId: string, scope: CapScope, login: string, { capUsd, by }: CapChange): Promise<boolean> {
    if (!(await this.#exists(orgId))) return false;
    if (capUsd === null) {
      const { orgId: org, scope: kind, login: user } = corelliaSpendCaps;
      await this.#db.delete(corelliaSpendCaps).where(and(eq(org, orgId), eq(kind, scope), eq(user, login)));
      return true;
    }
    const values = { capMicros: toMicros(capUsd), setBy: by, setAt: this.#now() };
    await this.#db
      .insert(corelliaSpendCaps)
      .values({ orgId, scope, login, ...values })
      .onConflictDoUpdate({ target: [corelliaSpendCaps.orgId, corelliaSpendCaps.scope, corelliaSpendCaps.login], set: values });
    return true;
  }

  async #exists(orgId: string): Promise<boolean> {
    return (await this.#db.select({ id: corelliaOrgs.id }).from(corelliaOrgs).where(eq(corelliaOrgs.id, orgId))).length > 0;
  }
}
