/**
 * Stripe as the billing provider (ADR-063): Checkout collects the payment
 * method, a subscription to one metered price invoices each month's usage, and
 * meter events report it.
 *
 * One unit of the meter is one micro-dollar the org owes, markup included. The
 * price therefore has to charge exactly that per unit, and {@link StripeProvider.check}
 * refuses to work with one that does not.
 */

import { BillingRefused, type AccountState, type BillingAccount, type BillingDelivery, type BillingProvider, type DeliverySubject, type Usage } from './provider.js';
import { StripeClient } from './stripe-client.js';
import { isSignedByStripe } from './stripe-signature.js';

/** One micro-dollar in the unit Stripe prices in: cents, as a decimal string. */
const MICRO_DOLLAR_IN_CENTS = 0.0001;

const DAY_MS = 86_400_000;

export interface StripeSettings {
  secretKey: string;
  webhookSecret: string;
  /** The metered price every org subscribes to. */
  priceId: string;
}

/** Where the settings come from on a host. */
export const STRIPE_ENV = { secretKey: 'STRIPE_SECRET_KEY', webhookSecret: 'STRIPE_WEBHOOK_SECRET', priceId: 'STRIPE_PRICE_ID' } as const;

/** The host's Stripe settings, or null when it has none. Some but not all of them is a mistake, not a choice. */
export function stripeFromEnv(env: Readonly<Record<string, string | undefined>>): StripeSettings | null {
  const names = Object.values(STRIPE_ENV);
  const missing = names.filter((name) => !env[name]?.trim());
  if (missing.length === names.length) return null;
  if (missing.length > 0) throw new Error(`billing needs all of ${names.join(', ')}; missing: ${missing.join(', ')}`);
  const read = (name: string) => env[name]!.trim();
  return { secretKey: read(STRIPE_ENV.secretKey), webhookSecret: read(STRIPE_ENV.webhookSecret), priceId: read(STRIPE_ENV.priceId) };
}

interface Price {
  active: boolean;
  currency: string;
  billing_scheme: string;
  unit_amount_decimal: string | null;
  transform_quantity: unknown;
  recurring: { interval: string; interval_count: number; usage_type: string; meter: string | null } | null;
}
interface Meter {
  event_name: string;
  status: string;
  default_aggregation: { formula: string };
  customer_mapping: { event_payload_key: string };
  value_settings: { event_payload_key: string };
}
interface Customer {
  id: string;
  deleted?: boolean;
  invoice_settings?: { default_payment_method: string | null };
}
interface Session {
  id: string;
  url: string | null;
  status: string;
  setup_intent: { payment_method: string | null } | null;
}
interface Subscription {
  id: string;
  status: string;
  items: { data: Array<{ price: { id: string } }> };
}

/** A payment-method form: its address while it can be filled in, then what it collected. */
interface Setup {
  url: string | null;
  paymentMethod: string | null;
}
const CLOSED: Setup = { url: null, paymentMethod: null };

/** What stands between a live subscription and good standing. An ended one is in neither list. */
const IN_GOOD_STANDING: ReadonlySet<string> = new Set(['active', 'trialing']);
const HELD_UP: Readonly<Record<string, string>> = {
  past_due: 'its last invoice is unpaid',
  unpaid: 'its last invoice is unpaid',
  incomplete: 'its first invoice is unpaid',
  paused: 'its billing is paused',
};

export class StripeProvider implements BillingProvider {
  /** Stripe recognises a repeated `/v2` request for thirty days; two are left as margin. */
  readonly repeatWindowMs = 28 * DAY_MS;
  readonly #stripe: StripeClient;
  readonly #webhookSecret: string;
  readonly #priceId: string;
  readonly #now: () => number;
  #meter: Meter | null = null;

  constructor({ secretKey, webhookSecret, priceId }: StripeSettings, { fetchImpl = fetch, now = Date.now }: { fetchImpl?: typeof fetch; now?: () => number } = {}) {
    this.#stripe = new StripeClient(secretKey, fetchImpl);
    this.#webhookSecret = webhookSecret;
    this.#priceId = priceId;
    this.#now = now;
  }

  async check(): Promise<void> {
    await this.#usageMeter();
  }

  async createCustomer({ login, reference }: { login: string; reference: string }): Promise<string> {
    const params = { name: login, 'metadata[corellia_org]': reference };
    return (await this.#stripe.post<Customer>('/v1/customers', params, `corellia-customer-${reference}`)).id;
  }

  async beginSetup({ customerId, reference, setupId }: BillingAccount & { customerId: string }, returnUrl: string): Promise<{ id: string; url: string }> {
    const session = await this.#stripe.post<Session>(
      '/v1/checkout/sessions',
      { mode: 'setup', currency: 'usd', customer: customerId, success_url: returnUrl, cancel_url: returnUrl },
      // Keyed on the setup before it, so two requests at once open one page.
      `corellia-setup-${reference}-${setupId ?? 'first'}`,
    );
    if (session.url === null) throw new BillingRefused('Stripe opened a Checkout page without an address');
    return { id: session.id, url: session.url };
  }

  async portalUrl(customerId: string, returnUrl: string): Promise<string> {
    const session = await this.#stripe.post<{ url: string }>('/v1/billing_portal/sessions', { customer: customerId, return_url: returnUrl });
    return session.url;
  }

  async read(account: BillingAccount): Promise<AccountState> {
    const { customerId, setupId } = account;
    const customer = customerId === null ? null : await this.#customer(customerId);
    if (customer === null) return { customerId: null, setupId, setupOpen: false, setupUrl: null, subscriptionId: null, status: 'unset', reason: null };

    const setup = account.setupOpen && setupId !== null ? await this.#setup(setupId) : CLOSED;
    const completed = setup.paymentMethod !== null;
    if (setup.paymentMethod !== null) await this.#payWith(customer.id, setup.paymentMethod);
    const subscription = completed ? await this.#subscribe(customer.id, setupId!) : await this.#subscription(account.subscriptionId);
    const canPay = completed || (customer.invoice_settings?.default_payment_method ?? null) !== null;
    return {
      customerId: customer.id,
      setupId,
      setupOpen: setup.url !== null,
      setupUrl: setup.url,
      subscriptionId: subscription?.id ?? null,
      ...standing(subscription, canPay),
    };
  }

  async report({ id, customerId, micros }: Usage): Promise<void> {
    const meter = await this.#usageMeter();
    const payload = { [meter.customer_mapping.event_payload_key]: customerId, [meter.value_settings.event_payload_key]: String(micros) };
    try {
      await this.#stripe.postJson('/v2/billing/meter_events', { event_name: meter.event_name, identifier: id, payload }, id);
    } catch (err) {
      if (err instanceof BillingRefused && err.code === 'duplicate_meter_event') return;
      throw err;
    }
  }

  subjectOf({ body, header }: BillingDelivery): DeliverySubject {
    if (!isSignedByStripe(this.#webhookSecret, body, header('stripe-signature'), this.#now())) return 'forged';
    let event: { data?: { object?: { object?: string; id?: string; customer?: string | null } } } | null;
    try {
      event = JSON.parse(new TextDecoder().decode(body)) as typeof event;
    } catch {
      return 'unreadable';
    }
    const about = event?.data?.object;
    return { customerId: (about?.object === 'customer' ? about.id : about?.customer) ?? null };
  }

  // ── reading Stripe ────────────────────────────────────────────────────────

  /** The meter behind the price, once both are known to charge one micro-dollar a unit. */
  async #usageMeter(): Promise<Meter> {
    if (this.#meter !== null) return this.#meter;
    const price = await this.#stripe.get<Price>(`/v1/prices/${encodeURIComponent(this.#priceId)}`);
    const meterId = price.recurring?.meter ?? null;
    const meter = meterId === null ? null : await this.#stripe.get<Meter>(`/v1/billing/meters/${encodeURIComponent(meterId)}`);
    if (meter === null || !chargesMicroDollars(price) || meter.status !== 'active' || meter.default_aggregation.formula !== 'sum') {
      throw new BillingRefused(
        `${STRIPE_ENV.priceId} must be an active price in US dollars, billed monthly per unit at $0.000001 (${MICRO_DOLLAR_IN_CENTS} cents), on an active meter that sums its values`,
      );
    }
    this.#meter = meter;
    return meter;
  }

  async #customer(id: string): Promise<Customer | null> {
    const customer = await this.#existing<Customer>(`/v1/customers/${encodeURIComponent(id)}`);
    return customer?.deleted === true ? null : customer;
  }

  async #setup(id: string): Promise<Setup> {
    const session = await this.#existing<Session>(`/v1/checkout/sessions/${encodeURIComponent(id)}`, { 'expand[]': 'setup_intent' });
    if (session?.status === 'complete') return { url: null, paymentMethod: session.setup_intent?.payment_method ?? null };
    return session?.status === 'open' ? { url: session.url, paymentMethod: null } : CLOSED;
  }

  async #payWith(customerId: string, paymentMethod: string): Promise<void> {
    await this.#stripe.post(`/v1/customers/${encodeURIComponent(customerId)}`, { 'invoice_settings[default_payment_method]': paymentMethod });
  }

  /**
   * Subscribe the customer to the metered price, unless it is already. Invoices
   * close with the calendar month in UTC, the period spend caps are counted over.
   */
  async #subscribe(customerId: string, setupId: string): Promise<Subscription> {
    const { data } = await this.#stripe.get<{ data: Subscription[] }>('/v1/subscriptions', { customer: customerId, price: this.#priceId, limit: 100 });
    const live = data.find((s) => this.#isLive(s));
    if (live !== undefined) return live;
    const anchor = 'billing_cycle_anchor_config';
    return this.#stripe.post<Subscription>(
      '/v1/subscriptions',
      { customer: customerId, 'items[0][price]': this.#priceId, [`${anchor}[day_of_month]`]: 1, [`${anchor}[hour]`]: 0, [`${anchor}[minute]`]: 0, [`${anchor}[second]`]: 0 },
      `corellia-subscription-${setupId}`,
    );
  }

  /** The subscription, or null once it has ended or no longer has the price usage is reported under. */
  async #subscription(id: string | null): Promise<Subscription | null> {
    if (id === null) return null;
    const subscription = await this.#existing<Subscription>(`/v1/subscriptions/${encodeURIComponent(id)}`);
    return subscription !== null && this.#isLive(subscription) ? subscription : null;
  }

  #isLive({ status, items }: Subscription): boolean {
    return (IN_GOOD_STANDING.has(status) || status in HELD_UP) && items.data.some((item) => item.price.id === this.#priceId);
  }

  async #existing<T>(path: string, query: Record<string, string> = {}): Promise<T | null> {
    try {
      return await this.#stripe.get<T>(path, query);
    } catch (err) {
      if (err instanceof BillingRefused && err.code === 'resource_missing') return null;
      throw err;
    }
  }
}

function chargesMicroDollars({ active, currency, billing_scheme, unit_amount_decimal, transform_quantity, recurring }: Price): boolean {
  const monthly = recurring?.interval === 'month' && recurring.interval_count === 1 && recurring.usage_type === 'metered';
  const perUnit = billing_scheme === 'per_unit' && transform_quantity === null && Number(unit_amount_decimal) === MICRO_DOLLAR_IN_CENTS;
  return active && currency === 'usd' && monthly && perUnit;
}

function standing(subscription: Subscription | null, canPay: boolean): Pick<AccountState, 'status' | 'reason'> {
  if (subscription === null) return { status: 'unset', reason: null };
  if (!canPay) return { status: 'stopped', reason: 'it has no payment method on file' };
  const heldUp = HELD_UP[subscription.status];
  return heldUp === undefined ? { status: 'ready', reason: null } : { status: 'stopped', reason: heldUp };
}
