/**
 * The seam between the factory's billing and whoever takes the money (ADR-063).
 *
 * The factory needs four things of a provider: a customer per org, a payment
 * method the org gives it directly, word on whether the org is in good standing,
 * and a meter that can be told about usage more than once and count it once.
 * Prices, invoices, receipts, and card details stay on the provider's side.
 */

import type { BillingStatus } from '../db/schema.js';

/** The provider's records for one org, as the factory last knew them. */
export interface BillingAccount {
  /** Names this org in requests that must not create something twice. */
  reference: string;
  customerId: string | null;
  /** The last form the org was sent to for a payment method, and whether it may still be filled in. */
  setupId: string | null;
  setupOpen: boolean;
  /** The standing agreement usage is invoiced under. */
  subscriptionId: string | null;
}

/** An account as the provider has it now. */
export interface AccountState extends Omit<BillingAccount, 'reference'> {
  /** The open setup's page, while there is one. */
  setupUrl: string | null;
  status: BillingStatus;
  /** What has to be put right, as a clause: "its last invoice is unpaid". Only when `stopped`. */
  reason: string | null;
}

/** Usage to add to a customer's meter. */
export interface Usage {
  /** Sent with every attempt to report the same usage. */
  id: string;
  customerId: string;
  micros: number;
}

/** One delivery to the billing webhook, exactly as it arrived. */
export interface BillingDelivery {
  body: Uint8Array;
  header: (name: string) => string | undefined;
}

/** Whom a delivery is about, if the provider signed it at all. */
export type DeliverySubject = { customerId: string | null } | 'forged' | 'unreadable';

export interface BillingProvider {
  /** How long after a first attempt the provider still recognises a repeat of the same usage. */
  readonly repeatWindowMs: number;
  /** Reject unless the provider's side is set up to charge exactly what the factory reports. */
  check(): Promise<void>;
  /** Create the org's customer. The same reference gives the same customer. */
  createCustomer(org: { login: string; reference: string }): Promise<string>;
  /** Start collecting a payment method on the provider's own page. Repeating the call for an unchanged account gives the same page. */
  beginSetup(account: BillingAccount & { customerId: string }, returnUrl: string): Promise<{ id: string; url: string }>;
  /** Where the org is sent to change its payment method and see its invoices. */
  portalUrl(customerId: string, returnUrl: string): Promise<string>;
  /** Read the account back, first finishing a setup its org has completed. */
  read(account: BillingAccount): Promise<AccountState>;
  /** Report usage. Resolves once the provider has counted it, now or on an earlier attempt. */
  report(usage: Usage): Promise<void>;
  /** Check who sent a delivery, and read from it only which customer to look at again. */
  subjectOf(delivery: BillingDelivery): DeliverySubject;
}

/** The provider answered no: nothing happened, and asking the same again will not help. Its message holds no secret. */
export class BillingRefused extends Error {
  constructor(message: string, readonly code: string | null = null) {
    super(message);
    this.name = 'BillingRefused';
  }
}

/** There was no definite answer: the request may or may not have taken effect. */
export class BillingUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BillingUnavailable';
  }
}
