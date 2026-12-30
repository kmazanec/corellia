/**
 * Whether an org pays for the operator's model key (ADR-063), as the control
 * plane last read it from the billing provider. Workers never ask the provider.
 */

import type pg from 'pg';

import type { BilledTerms } from '../contract/credentials.js';

/**
 * - `off`     — this deployment takes no payments.
 * - `unset`   — the org has no payment method on file.
 * - `stopped` — it has one, but may not run up more until `reason` is dealt with.
 * - `ready`   — it is in good standing, has agreed to `terms`, and has a spend cap,
 *   without which its bill would have no limit.
 */
export type BillingStanding = { state: 'off' | 'unset' } | { state: 'stopped'; reason: string } | { state: 'ready'; terms: BilledTerms };

interface Row {
  org_id: string;
  enabled: boolean | null;
  status: string | null;
  status_reason: string | null;
  customer_id: string | null;
  markup_bps: number | null;
  capped: boolean;
}

export async function readBillingStandings(c: pg.ClientBase | pg.Pool, orgIds: readonly string[]): Promise<Map<string, BillingStanding>> {
  const { rows } = await c.query<Row>(
    `SELECT o.id AS org_id, b.enabled, a.status, a.status_reason, a.customer_id, a.markup_bps,
            EXISTS (SELECT 1 FROM corellia_spend_caps c WHERE c.org_id = o.id AND c.scope = 'org') AS capped
     FROM unnest($1::text[]) AS o (id)
     LEFT JOIN corellia_billing b ON b.id = 1
     LEFT JOIN corellia_org_billing a ON a.org_id = o.id`,
    [orgIds],
  );
  return new Map(rows.map((row) => [row.org_id, standingOf(row)]));
}

function standingOf({ enabled, status, status_reason, customer_id, markup_bps, capped }: Row): BillingStanding {
  if (enabled !== true) return { state: 'off' };
  if (status === 'stopped') return { state: 'stopped', reason: status_reason ?? 'its billing account is not in good standing' };
  if (status !== 'ready' || customer_id === null || markup_bps === null) return { state: 'unset' };
  if (!capped) return { state: 'stopped', reason: 'it has no spend cap' };
  return { state: 'ready', terms: { customerId: customer_id, markupBps: markup_bps } };
}
