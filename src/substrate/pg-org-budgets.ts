/** Reads what an org's jobs may spend, and have spent, from Postgres (ADR-063). */

import type pg from 'pg';

import { readBillingStandings } from '../credentials/billing-standing.js';
import { modelKeyChoice } from '../credentials/model-key.js';
import { grantedMicros, orgBudget, reservation, spendPeriod, type Caps, type OrgBudget, type Payer, type SpendEntry } from './spend-caps.js';

type Client = pg.ClientBase | pg.Pool;

/** The budgets that bound something: those of the orgs in `orgIds` with a cap of any kind. */
export async function readCappedBudgets(c: Client, orgIds: readonly string[], now: number): Promise<Map<string, OrgBudget>> {
  const { rows } = await c.query<{ org_id: string }>('SELECT DISTINCT org_id FROM corellia_spend_caps WHERE org_id = ANY($1)', [orgIds]);
  return rows.length === 0 ? new Map() : readOrgBudgets(c, rows.map((r) => r.org_id), now);
}

/** The budget of every org in `orgIds` for the month open at `now`, capped or not. */
export async function readOrgBudgets(c: Client, orgIds: readonly string[], now: number): Promise<Map<string, OrgBudget>> {
  const caps = await readCaps(c, orgIds);
  const spent = await readSpent(c, orgIds, spendPeriod(now).start);
  const reserved = await readReserved(c, orgIds);
  const payers = await readPayers(c, orgIds);
  return new Map(
    orgIds.map((id) => {
      const { login, payer } = payers.get(id) ?? { login: id, payer: { onHouseKey: true, markupBps: 0 } };
      return [id, orgBudget({ login, payer, caps: caps.get(id) ?? NO_CAPS, spent: spent.get(id) ?? [], reserved: reserved.get(id) ?? [] })];
    }),
  );
}

const NO_CAPS: Caps = { org: null, house: null, users: new Map() };

async function readCaps(c: Client, orgIds: readonly string[]): Promise<Map<string, Caps>> {
  const { rows } = await c.query<{ org_id: string; scope: string; user_id: string; cap_micros: string }>(
    'SELECT org_id, scope, user_id, cap_micros FROM corellia_spend_caps WHERE org_id = ANY($1)',
    [orgIds],
  );
  return mapGroups(rows, (caps): Caps => {
    const only = (scope: string) => caps.filter((r) => r.scope === scope);
    const one = (scope: string) => only(scope).map((r) => Number(r.cap_micros))[0] ?? null;
    return { org: one('org'), house: one('house'), users: new Map(only('user').map((r) => [r.user_id, Number(r.cap_micros)])) };
  });
}

/** A run whose key was never recorded counts as the operator's key, so its limit errs toward stopping. */
const ON_HOUSE_KEY = `key_source IS DISTINCT FROM 'org'`;

async function readSpent(c: Client, orgIds: readonly string[], since: number): Promise<Map<string, SpendEntry[]>> {
  const { rows } = await c.query<{ org_id: string; user_id: string | null; on_house_key: boolean; cost: string; counted: string }>(
    `SELECT org_id, user_id, ${ON_HOUSE_KEY} AS on_house_key, sum(cost_micros) AS cost, sum(counted_micros) AS counted
     FROM corellia_spend WHERE org_id = ANY($1) AND at >= $2 GROUP BY 1, 2, 3`,
    [orgIds, since],
  );
  return mapGroups(rows, (runs) =>
    runs.map((r) => ({ userId: r.user_id, onHouseKey: r.on_house_key, costMicros: Number(r.cost), countedMicros: Number(r.counted) })),
  );
}

/**
 * What the orgs' running jobs hold, wherever they run. A job whose lease has
 * lapsed still counts: what it spent is not known until it is settled.
 */
async function readReserved(c: Client, orgIds: readonly string[]): Promise<Map<string, SpendEntry[]>> {
  const { rows } = await c.query<{
    org_id: string;
    commissioned_by_id: string | null;
    on_house_key: boolean;
    granted_micros: string | null;
    ceiling_usd: number | null;
    markup_bps: number;
  }>(
    `SELECT org_id, commissioned_by_id, ${ON_HOUSE_KEY} AS on_house_key, granted_micros,
            (input->>'spendCeilingUsd')::double precision AS ceiling_usd, markup_bps
     FROM corellia_jobs WHERE state = 'running' AND org_id = ANY($1)`,
    [orgIds],
  );
  return mapGroups(rows, (jobs) =>
    jobs.map((r) =>
      reservation({
        commissionedById: r.commissioned_by_id,
        onHouseKey: r.on_house_key,
        // A job claimed by a worker that records no grant holds the ceiling it was commissioned with.
        grantedMicros: r.granted_micros === null ? grantedMicros(r.ceiling_usd === null ? {} : { spendCeilingUsd: r.ceiling_usd }) : Number(r.granted_micros),
        markupBps: r.markup_bps,
      }),
    ),
  );
}

/** What each org's next job would run on, as the control plane and the worker decide it. */
async function readPayers(c: Client, orgIds: readonly string[]): Promise<Map<string, { login: string; payer: Payer }>> {
  const { rows } = await c.query<{ id: string; login: string; house_key_allowed: boolean; providers: string[] }>(
    `SELECT o.id, o.login, o.house_key_allowed,
            ARRAY(SELECT k.provider FROM corellia_org_keys k WHERE k.org_id = o.id) AS providers
     FROM corellia_orgs o WHERE o.id = ANY($1)`,
    [orgIds],
  );
  const standings = await readBillingStandings(c, orgIds);
  return new Map(
    rows.map((r) => {
      const choice = modelKeyChoice({ login: r.login, houseKeyAllowed: r.house_key_allowed, billing: standings.get(r.id)! }, r.providers);
      const billed = 'billed' in choice ? choice.billed : null;
      const onOwnKey = 'source' in choice && choice.source === 'org';
      return [r.id, { login: r.login, payer: { onHouseKey: !onOwnKey, markupBps: billed?.markupBps ?? 0 } }];
    }),
  );
}

function mapGroups<R extends { org_id: string }, T>(rows: readonly R[], fold: (group: R[]) => T): Map<string, T> {
  const groups = new Map<string, R[]>();
  for (const row of rows) groups.set(row.org_id, [...(groups.get(row.org_id) ?? []), row]);
  return new Map([...groups].map(([orgId, group]) => [orgId, fold(group)]));
}
