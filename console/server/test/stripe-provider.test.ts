/** What the Stripe adapter decides on its own: which settings and prices it takes, and which signatures. */

import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { StripeProvider, stripeFromEnv } from '../src/billing/stripe-provider.js';
import { isSignedByStripe } from '../src/billing/stripe-signature.js';
import { FakeStripe, STRIPE } from './fake-stripe.js';

describe('the host\'s Stripe settings', () => {
  const env = { STRIPE_SECRET_KEY: 'sk_1 ', STRIPE_WEBHOOK_SECRET: 'whsec_1', STRIPE_PRICE_ID: 'price_1' };

  it('are all there, or none of them', () => {
    expect(stripeFromEnv(env)).toEqual({ secretKey: 'sk_1', webhookSecret: 'whsec_1', priceId: 'price_1' });
    expect(stripeFromEnv({ STRIPE_SECRET_KEY: '', STRIPE_PRICE_ID: ' ' })).toBeNull();
    expect(() => stripeFromEnv({ ...env, STRIPE_WEBHOOK_SECRET: '' })).toThrow(/missing: STRIPE_WEBHOOK_SECRET$/);
  });
});

describe('the metered price', () => {
  const monthly = { interval: 'month', interval_count: 1, usage_type: 'metered', meter: 'mtr_1' };

  it.each([
    ['at another amount', { unit_amount_decimal: '0.01' }],
    ['in another currency', { currency: 'eur' }],
    ['sold by the package', { transform_quantity: { divide_by: 100, round: 'up' } }],
    ['in tiers', { billing_scheme: 'tiered', unit_amount_decimal: null }],
    ['billed yearly', { recurring: { ...monthly, interval: 'year' } }],
    ['not metered', { recurring: { ...monthly, usage_type: 'licensed', meter: null } }],
    ['no longer active', { active: false }],
  ])('is refused %s', async (_what, change) => {
    const stripe = new FakeStripe(Date.now);
    stripe.price = { ...stripe.price, ...change };
    await expect(new StripeProvider(STRIPE, { fetchImpl: stripe.fetch }).check()).rejects.toThrow(/STRIPE_PRICE_ID must be/);
  });
});

describe('Stripe\'s signature', () => {
  const NOW = Date.UTC(2026, 10, 10);
  const SECRET = 'whsec_current';
  const body = new TextEncoder().encode('{"id":"evt_1"}');
  const t = NOW / 1000;
  const v1 = (secret = SECRET, at = t) => createHmac('sha256', secret).update(`${at}.{"id":"evt_1"}`).digest('hex');
  const accepts = (header: string | undefined, now = NOW) => isSignedByStripe(SECRET, body, header, now);

  it('is over the time and the exact bytes, and is good for five minutes either way', () => {
    const header = `t=${t},v1=${v1()}`;
    expect(accepts(header)).toBe(true);
    expect(accepts(header, NOW + 300_000)).toBe(true);
    expect(accepts(header, NOW + 301_000)).toBe(false);
    expect(accepts(header, NOW - 301_000)).toBe(false);
    expect(accepts(`t=${t + 1},v1=${v1()}`)).toBe(false);
    expect(isSignedByStripe(SECRET, new TextEncoder().encode('{"id": "evt_1"}'), header, NOW)).toBe(false);
  });

  it('may come with others, in any order, while a secret is being rolled', () => {
    expect(accepts(`v0=${v1()},v1=${v1('whsec_old')},v1=${v1()},t=${t},secret=1`)).toBe(true);
    expect(accepts(`t=${t},v1=${v1('whsec_old')}`)).toBe(false);
    expect(accepts(`t=${t},v0=${v1()}`)).toBe(false);
  });

  it('is never inferred from a header that does not carry one', () => {
    for (const bad of [undefined, '', 't=', `t=${t}`, `v1=${v1()}`, `t=${t},v1=`, `t=${t},v1=${v1().slice(2)}`, `t=soon,v1=${v1()}`]) {
      expect(accepts(bad), String(bad)).toBe(false);
    }
  });
});
