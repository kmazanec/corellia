/**
 * Stripe as the console sees it, held in memory: customers, Checkout in setup
 * mode, subscriptions to one metered price, and the meter behind it. It checks
 * what Stripe checks (the key, the API version, how each namespace is encoded,
 * idempotency keys, repeated meter-event identifiers), so a request that would
 * fail there fails here.
 */

import { createHmac } from 'node:crypto';

import type { StripeSettings } from '../src/billing/stripe-provider.js';

export const STRIPE: StripeSettings = { secretKey: 'sk_test_the_factory_key', webhookSecret: 'whsec_the_webhook_secret', priceId: 'price_usage' };

interface Customer {
  id: string;
  object: 'customer';
  name: string;
  deleted?: boolean;
  invoice_settings: { default_payment_method: string | null };
}
interface Session {
  id: string;
  object: 'checkout.session';
  customer: string;
  url: string | null;
  status: 'open' | 'complete' | 'expired';
  payment_method: string | null;
}
interface Subscription {
  id: string;
  object: 'subscription';
  customer: string;
  status: string;
  items: { data: Array<{ price: { id: string } }> };
  anchor: string;
}

type Answer = [status: number, body: unknown];
type Fate = 'lost' | 'unanswered' | null;

const error = (status: number, code: string, message = code): Answer => [status, { error: { code, message } }];
const missing = (id: string): Answer => error(404, 'resource_missing', `No such object: '${id}'`);

export class FakeStripe {
  /** `METHOD path` of every request, in order. */
  readonly calls: string[] = [];
  readonly customers = new Map<string, Customer>();
  readonly subscriptions = new Map<string, Subscription>();
  /** Where people who leave each page are sent, in the order the pages were made. */
  readonly returnUrls: string[] = [];
  /** Every meter event counted, once each. */
  readonly usage: Array<{ identifier: string; customer: string; micros: number }> = [];
  price: Record<string, unknown> = {
    active: true,
    currency: 'usd',
    billing_scheme: 'per_unit',
    unit_amount_decimal: '0.0001',
    transform_quantity: null,
    recurring: { interval: 'month', interval_count: 1, usage_type: 'metered', meter: 'mtr_1' },
  };
  /**
   * What happens to a request on its way: null lets it through, `lost` drops it
   * before it arrives, `unanswered` lets it take effect and drops the answer. A
   * promise holds it on its way.
   */
  network: (call: string) => Fate | Promise<Fate> = () => null;
  /** An answer to give in place of the real one. */
  refusal: ((call: string) => Answer | null) | null = null;

  readonly #sessions = new Map<string, Session>();
  readonly #replays = new Map<string, { request: string; answer: Answer }>();
  readonly #now: () => number;
  #seq = 0;

  constructor(now: () => number) {
    this.#now = now;
  }

  answersFor(url: string): boolean {
    return new URL(url).host === 'api.stripe.com';
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const call = `${init?.method ?? 'GET'} ${url.pathname}`;
    this.calls.push(call);
    const fate = await this.network(call);
    if (fate === 'lost') throw new TypeError('fetch failed');
    const [status, body] = this.refusal?.(call) ?? this.#answer(call, url, init ?? {});
    if (fate === 'unanswered') throw new TypeError('terminated');
    return Response.json(body, { status });
  };

  // ── What people do on Stripe's own pages ──────────────────────────────────

  /** Fill in the payment-method form at `url`. */
  complete(url: string): void {
    const session = [...this.#sessions.values()].find((s) => s.url === url);
    if (session?.status !== 'open') throw new Error(`no open Checkout page at ${url}`);
    Object.assign(session, { status: 'complete', url: null, payment_method: this.#id('pm') });
  }

  expire(url: string): void {
    Object.assign([...this.#sessions.values()].find((s) => s.url === url)!, { status: 'expired', url: null });
  }

  subscriptionOf(customer: string): Subscription {
    return [...this.subscriptions.values()].filter((s) => s.customer === customer).at(-1)!;
  }

  /** What a customer owes, in dollars, at the price as it is. */
  owes(customer: string): number {
    const units = this.usage.filter((u) => u.customer === customer).reduce((sum, u) => sum + u.micros, 0);
    return (units * Number(this.price['unit_amount_decimal'])) / 100;
  }

  /** A delivery about `object`, signed as Stripe signs it. */
  delivery(object: unknown, { at = this.#now(), secret = STRIPE.webhookSecret }: { at?: number; secret?: string } = {}): { body: string; headers: Record<string, string> } {
    const body = JSON.stringify({ id: this.#id('evt'), object: 'event', type: 'something.changed', data: { object } });
    const t = Math.floor(at / 1000);
    const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
    return { body, headers: { 'stripe-signature': `t=${t},v1=${v1},v0=${'0'.repeat(64)}`, 'content-type': 'application/json' } };
  }

  // ── The API ───────────────────────────────────────────────────────────────

  #answer(call: string, url: URL, init: RequestInit): Answer {
    const headers = new Headers(init.headers);
    const key = headers.get('authorization')?.replace('Bearer ', '');
    if (key !== STRIPE.secretKey) return error(401, 'api_key_invalid', `Invalid API Key provided: ${key}`);
    if (!/^\d{4}-\d\d-\d\d\.[a-z]+$/.test(headers.get('stripe-version') ?? '')) return error(400, 'version_missing');
    if (init.method !== 'POST') return this.#route(call, url.searchParams);

    const v2 = url.pathname.startsWith('/v2/');
    if (headers.get('content-type') !== (v2 ? 'application/json' : 'application/x-www-form-urlencoded')) return error(400, 'wrong_encoding');
    const run = (): Answer => (v2 ? this.#meterEvent(JSON.parse(String(init.body))) : this.#route(call, new URLSearchParams(String(init.body))));
    const idempotencyKey = headers.get('idempotency-key');
    if (idempotencyKey === null) return run();
    const request = `${call} ${String(init.body)}`;
    const earlier = this.#replays.get(idempotencyKey);
    if (earlier !== undefined && earlier.request !== request) return error(400, 'idempotency_error');
    if (earlier !== undefined && !(v2 && earlier.answer[0] >= 400)) return earlier.answer;
    const answer = run();
    this.#replays.set(idempotencyKey, { request, answer });
    return answer;
  }

  #route(call: string, params: URLSearchParams): Answer {
    const [, method, resource, id] = /^(\S+) \/v1\/([a-z_]+(?:\/(?:sessions|meters))?)(?:\/([^/]+))?$/.exec(call) ?? [];
    switch (`${method} ${resource}`) {
      case 'GET prices':
        return id === STRIPE.priceId ? [200, { id, ...this.price }] : missing(id!);
      case 'GET billing/meters':
        return [200, { id, event_name: 'model_spend', status: 'active', default_aggregation: { formula: 'sum' }, customer_mapping: { event_payload_key: 'stripe_customer_id' }, value_settings: { event_payload_key: 'value' } }];
      case 'POST customers':
        return id === undefined ? this.#createCustomer(params) : this.#updateCustomer(id, params);
      case 'GET customers':
        return this.#existing(this.customers, id!);
      case 'POST checkout/sessions':
        return this.#createSession(params);
      case 'GET checkout/sessions':
        return this.#readSession(id!, params);
      case 'POST billing_portal/sessions':
        this.returnUrls.push(params.get('return_url')!);
        return [200, { url: `https://billing.stripe.test/${params.get('customer')}` }];
      case 'POST subscriptions':
        return this.#subscribe(params);
      case 'GET subscriptions':
        return id === undefined ? this.#listSubscriptions(params) : this.#existing(this.subscriptions, id);
      default:
        return error(404, 'unknown_route', call);
    }
  }

  #createCustomer(params: URLSearchParams): Answer {
    const customer: Customer = { id: this.#id('cus'), object: 'customer', name: params.get('name')!, invoice_settings: { default_payment_method: null } };
    this.customers.set(customer.id, customer);
    return [200, customer];
  }

  #updateCustomer(id: string, params: URLSearchParams): Answer {
    const customer = this.customers.get(id);
    if (customer === undefined) return missing(id);
    customer.invoice_settings.default_payment_method = params.get('invoice_settings[default_payment_method]');
    return [200, customer];
  }

  #createSession(params: URLSearchParams): Answer {
    if (params.get('mode') !== 'setup' || params.get('currency') !== 'usd') return error(400, 'parameter_missing');
    const id = this.#id('cs');
    this.returnUrls.push(params.get('success_url')!, params.get('cancel_url')!);
    const session: Session = { id, object: 'checkout.session', customer: params.get('customer')!, url: `https://checkout.stripe.test/${id}`, status: 'open', payment_method: null };
    this.#sessions.set(id, session);
    return [200, structuredClone(session)];
  }

  #readSession(id: string, params: URLSearchParams): Answer {
    const session = this.#sessions.get(id);
    if (session === undefined) return missing(id);
    const setupIntent = session.payment_method === null ? null : { payment_method: session.payment_method };
    return [200, { ...session, setup_intent: params.get('expand[]') === 'setup_intent' ? setupIntent : 'seti_1' }];
  }

  #subscribe(params: URLSearchParams): Answer {
    const customer = this.customers.get(params.get('customer')!);
    if (customer?.invoice_settings.default_payment_method == null) return error(400, 'resource_missing', 'This customer has no attached payment source');
    const anchor = ['day_of_month', 'hour', 'minute', 'second'].map((part) => params.get(`billing_cycle_anchor_config[${part}]`)).join(':');
    const subscription: Subscription = {
      id: this.#id('sub'),
      object: 'subscription',
      customer: customer.id,
      status: 'active',
      items: { data: [{ price: { id: params.get('items[0][price]')! } }] },
      anchor,
    };
    this.subscriptions.set(subscription.id, subscription);
    return [200, subscription];
  }

  #listSubscriptions(params: URLSearchParams): Answer {
    const data = [...this.subscriptions.values()].filter((s) => s.customer === params.get('customer') && s.status !== 'canceled' && s.items.data[0]!.price.id === params.get('price'));
    return [200, { object: 'list', data }];
  }

  #existing<T>(all: Map<string, T>, id: string): Answer {
    const found = all.get(id);
    return found === undefined ? missing(id) : [200, found];
  }

  #meterEvent({ identifier, event_name, payload }: { identifier: string; event_name: string; payload: Record<string, string> }): Answer {
    if (event_name !== 'model_spend') return error(400, 'no_meter');
    const customer = payload['stripe_customer_id'];
    if (customer === undefined || !this.customers.has(customer)) return error(400, 'payload_no_customer_defined');
    if (!/^\d{1,15}$/.test(payload['value'] ?? '')) return error(400, 'payload_invalid_value');
    if (this.usage.some((u) => u.identifier === identifier)) return error(400, 'duplicate_meter_event');
    this.usage.push({ identifier, customer, micros: Number(payload['value']) });
    return [200, { object: 'v2.billing.meter_event', identifier, event_name, payload }];
  }

  #id(prefix: string): string {
    return `${prefix}_${(this.#seq += 1)}`;
  }
}
