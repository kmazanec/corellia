/**
 * What an org's jobs may spend in a calendar month (ADR-063): the caps its
 * admins set, the limit a factory admin sets on its use of the operator's key,
 * and what has been spent against them. The queue enforces caps when it hands a
 * job out; this module sets them, shows them, and says up front when a
 * commission could never start.
 */

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaOrgs, corelliaSpendCaps, corelliaUsers, type CapScope } from '../db/schema.js';
import { capProblem, readOrgBudgets, toMicros, withoutReservations, type CommissionInput, type JobRecord, type OrgBudget } from '../factory.js';

type Client = pg.ClientBase | pg.Pool;

/** A commission about to be queued, as the caps look at it. */
export interface Unqueued extends Pick<JobRecord, 'commissionedBy' | 'commissionedById'> {
  orgId: string;
  input: Pick<CommissionInput, 'spendCeilingUsd'>;
  /** Whether whoever asks may be told what the org spends. */
  seesSpend: boolean;
}

/**
 * Why a commission could not start even with nothing else running, or null when
 * it could. One that only has to wait for running jobs is queued, and the queue
 * says what it is waiting for.
 */
export async function unfundable(c: Client, { orgId, seesSpend, ...job }: Unqueued, now: number): Promise<string | null> {
  const budget = withoutReservations(await budgetOf(c, orgId, now));
  const problem = capProblem({ ...job, attempts: 0 }, budget);
  if (problem === null || seesSpend) return problem;
  return `A monthly spend cap of ${budget.login} leaves too little for this job. An admin of ${budget.login} can say more.`;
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

  /** The current logins of the users a budget names, by id. */
  async loginsOf({ users }: OrgBudget): Promise<Map<string, string>> {
    const { id, login } = corelliaUsers;
    const rows = await this.#db.select({ id, login }).from(corelliaUsers).where(inArray(id, [...users.keys()]));
    return new Map(rows.map((r) => [r.id, r.login]));
  }

  /**
   * The id of the user with this login, or null when nobody with it has signed in.
   * A login given up on GitHub can be on record for two: it is the one's seen last.
   */
  async userCalled(login: string): Promise<string | null> {
    const [user] = await this.#db
      .select({ id: corelliaUsers.id })
      .from(corelliaUsers)
      .where(eq(sql`lower(${corelliaUsers.login})`, login.toLowerCase()))
      .orderBy(desc(corelliaUsers.lastSeenAt))
      .limit(1);
    return user?.id ?? null;
  }

  /** Cap everything the org's jobs spend. Here and below, false when there is no such org. */
  capOrg(orgId: string, change: CapChange): Promise<boolean> {
    return this.#set(orgId, 'org', '', change);
  }

  /** Cap what one user's commissions spend, within the org. It follows the account through a change of login. */
  capUser(orgId: string, userId: string, change: CapChange): Promise<boolean> {
    return this.#set(orgId, 'user', userId, change);
  }

  /** Limit what the org spends on the operator's key, at the provider's price. */
  capHouse(orgId: string, change: CapChange): Promise<boolean> {
    return this.#set(orgId, 'house', '', change);
  }

  /** {@link unfundable}, now. */
  commissionProblem(commission: Unqueued): Promise<string | null> {
    return unfundable(this.#pool, commission, this.#now());
  }

  #budget(orgId: string): Promise<OrgBudget> {
    return budgetOf(this.#pool, orgId, this.#now());
  }

  async #set(orgId: string, scope: CapScope, userId: string, { capUsd, by }: CapChange): Promise<boolean> {
    if (!(await this.#exists(orgId))) return false;
    if (capUsd === null) {
      const { orgId: org, scope: kind, userId: user } = corelliaSpendCaps;
      await this.#db.delete(corelliaSpendCaps).where(and(eq(org, orgId), eq(kind, scope), eq(user, userId)));
      return true;
    }
    const values = { capMicros: toMicros(capUsd), setBy: by, setAt: this.#now() };
    await this.#db
      .insert(corelliaSpendCaps)
      .values({ orgId, scope, userId, ...values })
      .onConflictDoUpdate({ target: [corelliaSpendCaps.orgId, corelliaSpendCaps.scope, corelliaSpendCaps.userId], set: values });
    return true;
  }

  async #exists(orgId: string): Promise<boolean> {
    return (await this.#db.select({ id: corelliaOrgs.id }).from(corelliaOrgs).where(eq(corelliaOrgs.id, orgId))).length > 0;
  }
}
