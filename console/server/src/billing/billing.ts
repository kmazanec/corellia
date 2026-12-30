/**
 * Orgs that pay for the operator's model key (ADR-063): the rate a factory admin
 * offers, the orgs that accepted it, and where each stands with the billing
 * provider.
 *
 * What an org may do is decided by its row in `corellia_org_billing`, which says
 * only what the provider last said. Everything here that changes a row reads the
 * provider first, so a webhook, a page refresh, and the periodic sweep all lead
 * to the same place, in any order and any number of times.
 */

import { randomUUID } from 'node:crypto';

import { and, eq, gte, isNotNull, lte, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { corelliaBilling, corelliaOrgBilling, corelliaOrgs, corelliaSpend } from '../db/schema.js';
import { spendPeriod } from '../factory.js';
import type { BillingDelivery, BillingProvider } from './provider.js';

/** A row read this recently is shown as it is. */
const FRESH_MS = 10 * 60_000;
/** How long a missed webhook can go unnoticed. */
const SWEEP_AFTER_MS = 60 * 60_000;
const SWEEP_BATCH = 25;

export type OrgAccount = typeof corelliaOrgBilling.$inferSelect;

/** Why an org cannot accept the markup it sent. */
export type RateProblem = { problem: 'no-rate' } | { problem: 'other-rate'; offeredBps: number };
export type SetupResult = { url: string } | { problem: 'no-org' | 'already-set-up' } | RateProblem;

export interface BillingDeps {
  db: NodePgDatabase;
  provider: BillingProvider;
  now: () => number;
}

export class Billing {
  readonly #db: NodePgDatabase;
  readonly #provider: BillingProvider;
  readonly #now: () => number;

  constructor({ db, provider, now }: BillingDeps) {
    this.#db = db;
    this.#provider = provider;
    this.#now = now;
  }

  // ── The rate ──────────────────────────────────────────────────────────────

  /** The markup offered to orgs, in hundredths of a percent, or null while a factory admin has set none. */
  async offeredBps(): Promise<number | null> {
    const [row] = await this.#db.select({ markupBps: corelliaBilling.markupBps }).from(corelliaBilling);
    return row?.markupBps ?? null;
  }

  /** Offer orgs a new markup. One that has agreed to another keeps it until it accepts this one. */
  async offer(markupBps: number, by: string): Promise<void> {
    const offer = { markupBps, setBy: by, setAt: this.#now() };
    await this.#db.insert(corelliaBilling).values({ enabled: true, ...offer }).onConflictDoUpdate({ target: corelliaBilling.id, set: offer });
  }

  /** Move an org onto the offered markup, for the runs it starts from now on. */
  async accept(orgId: string, markupBps: number, by: string): Promise<'accepted' | 'not-set-up' | RateProblem> {
    const problem = await this.#rateProblem(markupBps);
    if (problem !== null) return problem;
    const changed = await this.#db
      .update(corelliaOrgBilling)
      .set({ markupBps, agreedBy: by, agreedAt: this.#now() })
      .where(eq(corelliaOrgBilling.orgId, orgId))
      .returning({ orgId: corelliaOrgBilling.orgId });
    return changed.length > 0 ? 'accepted' : 'not-set-up';
  }

  // ── An org's account ──────────────────────────────────────────────────────

  /** The org's account, read again from the provider when it is not fresh and the provider can be asked. */
  async account(orgId: string): Promise<OrgAccount | null> {
    const account = await this.#account(orgId);
    if (account === null || (!account.setupOpen && this.#now() - account.readAt <= FRESH_MS)) return account;
    return this.#refresh(account).catch(() => account);
  }

  /** The provider's page where the org enters a payment method, having accepted the markup it is told of. */
  async beginSetup(orgId: string, o: { markupBps: number; by: string; returnUrl: string }): Promise<SetupResult> {
    const problem = await this.#rateProblem(o.markupBps);
    if (problem !== null) return problem;
    await this.#provider.check();
    const [org] = await this.#db.select({ login: corelliaOrgs.login }).from(corelliaOrgs).where(eq(corelliaOrgs.id, orgId));
    if (org === undefined) return { problem: 'no-org' };

    const agreed = { markupBps: o.markupBps, agreedBy: o.by, agreedAt: this.#now() };
    await this.#db.insert(corelliaOrgBilling).values({ orgId, reference: randomUUID(), ...agreed }).onConflictDoNothing();
    // What the org last started may be finished by now, or its customer gone.
    const found = (await this.#account(orgId))!;
    const { account, setupUrl } = await this.#reread(found);
    if (account.subscriptionId !== null) return { problem: 'already-set-up' };

    await this.#db.update(corelliaOrgBilling).set(agreed).where(eq(corelliaOrgBilling.orgId, orgId));
    if (setupUrl !== null) return { url: setupUrl };
    const customerId = account.customerId ?? (await this.#createCustomer(account, org.login));
    // The setup named is the one that was read. `account` may by now hold one that another request has just begun, and naming that would open a second page.
    const setup = await this.#provider.beginSetup({ ...account, setupId: found.setupId, customerId }, o.returnUrl);
    await this.#db.update(corelliaOrgBilling).set({ setupId: setup.id, setupOpen: true }).where(eq(corelliaOrgBilling.orgId, orgId));
    return { url: setup.url };
  }

  /** Where the org changes its payment method and finds its invoices, or null when it has no account. */
  async portalUrl(orgId: string, returnUrl: string): Promise<string | null> {
    const customerId = (await this.#account(orgId))?.customerId ?? null;
    return customerId === null ? null : this.#provider.portalUrl(customerId, returnUrl);
  }

  /** What the org has been charged for jobs that stopped this month. */
  async chargedMicros(orgId: string): Promise<number> {
    const [row] = await this.#db
      .select({ micros: sql<number>`COALESCE(sum(${corelliaSpend.chargedMicros}), 0)::float8` })
      .from(corelliaSpend)
      .where(and(eq(corelliaSpend.orgId, orgId), gte(corelliaSpend.at, spendPeriod(this.#now()).start)));
    return row!.micros;
  }

  // ── Keeping up with the provider ──────────────────────────────────────────

  /** Handle one webhook delivery: whatever it says, look at the customer it names again. */
  async delivered(delivery: BillingDelivery): Promise<'handled' | 'forged' | 'unreadable'> {
    const subject = this.#provider.subjectOf(delivery);
    if (typeof subject === 'string') return subject;
    if (subject.customerId === null) return 'handled';
    const [account] = await this.#db.select().from(corelliaOrgBilling).where(eq(corelliaOrgBilling.customerId, subject.customerId));
    if (account !== undefined) await this.#refresh(account);
    return 'handled';
  }

  /** Read again every account a webhook may have missed. One that cannot be read does not keep the others waiting. */
  async sweep(): Promise<void> {
    const due = await this.#db
      .select()
      .from(corelliaOrgBilling)
      .where(and(isNotNull(corelliaOrgBilling.customerId), or(corelliaOrgBilling.setupOpen, lte(corelliaOrgBilling.readAt, this.#now() - SWEEP_AFTER_MS))))
      .orderBy(corelliaOrgBilling.readAt)
      .limit(SWEEP_BATCH);
    const failures: unknown[] = [];
    for (const account of due) await this.#refresh(account).catch((err: unknown) => failures.push(err));
    if (failures.length > 0) throw failures[0];
  }

  // ── internals ─────────────────────────────────────────────────────────────

  async #refresh(account: OrgAccount): Promise<OrgAccount> {
    return (await this.#reread(account)).account;
  }

  /**
   * Read `account` from the provider and record what it says. A slow read never
   * overwrites a later one, and one that began before the org was sent to a new
   * form does not close that form.
   */
  async #reread(account: OrgAccount): Promise<{ account: OrgAccount; setupUrl: string | null }> {
    const readAt = this.#now();
    const { customerId, setupId, setupOpen, setupUrl, subscriptionId, status, reason } = await this.#provider.read(account);
    // A customer the provider has deleted can only be replaced under another name.
    const reference = customerId === null && account.customerId !== null ? randomUUID() : account.reference;
    await this.#db
      .update(corelliaOrgBilling)
      .set({ reference, customerId, setupOpen, subscriptionId, status, statusReason: reason, readAt })
      .where(
        and(
          eq(corelliaOrgBilling.orgId, account.orgId),
          lte(corelliaOrgBilling.readAt, readAt),
          sql`(${corelliaOrgBilling.reference}, ${corelliaOrgBilling.customerId}, ${corelliaOrgBilling.setupId})
            IS NOT DISTINCT FROM (${account.reference}, ${account.customerId}::text, ${setupId}::text)`,
        ),
      );
    return { account: (await this.#account(account.orgId))!, setupUrl };
  }

  async #account(orgId: string): Promise<OrgAccount | null> {
    const [account] = await this.#db.select().from(corelliaOrgBilling).where(eq(corelliaOrgBilling.orgId, orgId));
    return account ?? null;
  }

  async #createCustomer({ orgId, reference }: OrgAccount, login: string): Promise<string> {
    const customerId = await this.#provider.createCustomer({ login, reference });
    await this.#db.update(corelliaOrgBilling).set({ customerId }).where(eq(corelliaOrgBilling.orgId, orgId));
    return customerId;
  }

  async #rateProblem(markupBps: number): Promise<RateProblem | null> {
    const offeredBps = await this.offeredBps();
    if (offeredBps === null) return { problem: 'no-rate' };
    return markupBps === offeredBps ? null : { problem: 'other-rate', offeredBps };
  }
}

/**
 * Tell the workers whether this deployment bills orgs. Only the control plane's
 * host holds the provider's settings, so it says so each time it starts; without
 * them no org's jobs run on a key it would have to pay for.
 */
export async function announceBilling(db: NodePgDatabase, enabled: boolean): Promise<void> {
  await db.insert(corelliaBilling).values({ enabled }).onConflictDoUpdate({ target: corelliaBilling.id, set: { enabled } });
}

/** Whether the org is billed, or is on its way to being. */
export const isPaying = (account: OrgAccount | null): boolean => account !== null && (account.status !== 'unset' || account.setupOpen);
