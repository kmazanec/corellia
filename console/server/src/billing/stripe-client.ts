/**
 * Requests to Stripe's API, over plain `fetch`.
 *
 * Every answer becomes one of three things: the parsed body, a
 * {@link BillingRefused} when Stripe said no, or a {@link BillingUnavailable}
 * when what happened is not known. The secret key is sent only to Stripe's own
 * host and appears in no error.
 */

import { BillingRefused, BillingUnavailable } from './provider.js';

const STRIPE_API = 'https://api.stripe.com';
/** The API version the shapes in `stripe-provider.ts` were written against. */
const STRIPE_VERSION = '2026-12-16.endive';
const TIMEOUT_MS = 20_000;

/** Answers that say "not now" rather than "no". */
const TRY_AGAIN: ReadonlySet<number> = new Set([409, 429]);

export type Params = Record<string, string | number>;

interface StripeError {
  error?: { code?: string; message?: string };
}

export class StripeClient {
  readonly #key: string;
  readonly #fetch: typeof fetch;

  constructor(secretKey: string, fetchImpl: typeof fetch) {
    this.#key = secretKey;
    this.#fetch = fetchImpl;
  }

  get<T>(path: string, query: Params = {}): Promise<T> {
    const search = form(query).toString();
    return this.#send(`${path}${search === '' ? '' : `?${search}`}`, { method: 'GET' });
  }

  /** Form-encoded, as the `/v1` endpoints take it. `idempotencyKey` makes a repeat within a day return the first result. */
  post<T>(path: string, body: Params, idempotencyKey?: string): Promise<T> {
    return this.#send(path, { method: 'POST', body: form(body).toString(), headers: headers('application/x-www-form-urlencoded', idempotencyKey) });
  }

  /** JSON, as the `/v2` endpoints take it. They recognise a repeated `idempotencyKey` for thirty days. */
  postJson<T>(path: string, body: unknown, idempotencyKey: string): Promise<T> {
    return this.#send(path, { method: 'POST', body: JSON.stringify(body), headers: headers('application/json', idempotencyKey) });
  }

  async #send<T>(path: string, init: { method: string; body?: string; headers?: Record<string, string> }): Promise<T> {
    let status: number;
    let body: unknown;
    try {
      const response = await this.#fetch(`${STRIPE_API}${path}`, {
        ...init,
        headers: { ...init.headers, authorization: `Bearer ${this.#key}`, 'stripe-version': STRIPE_VERSION },
        // A redirect would carry the key to an address nobody chose.
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      // Stripe answers in JSON; anything else came from something in between.
      body = JSON.parse(await response.text());
    } catch {
      throw new BillingUnavailable('Stripe did not answer');
    }
    if (status >= 200 && status < 300) return body as T;
    if (status >= 500 || TRY_AGAIN.has(status)) throw new BillingUnavailable(`Stripe answered ${status}`);
    throw this.#refusal(status, (body as StripeError).error);
  }

  #refusal(status: number, error: StripeError['error']): BillingRefused {
    // Stripe quotes part of a key it does not accept.
    if (status === 401) return new BillingRefused('Stripe does not accept STRIPE_SECRET_KEY');
    const said = (error?.message ?? 'no reason given').replaceAll(this.#key, '…');
    return new BillingRefused(`Stripe answered ${status}: ${said}`, error?.code ?? null);
  }
}

function headers(contentType: string, idempotencyKey: string | undefined): Record<string, string> {
  return { 'content-type': contentType, ...(idempotencyKey === undefined ? {} : { 'idempotency-key': idempotencyKey }) };
}

function form(params: Params): URLSearchParams {
  return new URLSearchParams(Object.entries(params).map(([name, value]): [string, string] => [name, String(value)]));
}
