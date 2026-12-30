/** Reporting usage: every charge reaches the meter, and none reaches it twice, however the sending goes. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';

import { StripeProvider } from '../src/billing/stripe-provider.js';
import { UsageReporter } from '../src/billing/usage-reporter.js';
import { ensureControlPlaneSchema } from '../src/factory.js';
import { DB_URL, MINUTE } from './console-harness.js';
import { FakeStripe, STRIPE } from './fake-stripe.js';
import { isolatedPool } from './pg-schema.js';

const DAY = 24 * 60 * MINUTE;
const SENDING = 'POST /v2/billing/meter_events';

describe.skipIf(!DB_URL)('the usage reporter', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;
  let stripe: FakeStripe;
  let now: number;
  let customer: string;

  const clock = () => now;
  const replica = () => new UsageReporter({ pool, provider: new StripeProvider(STRIPE, { fetchImpl: stripe.fetch, now: clock }), now: clock });
  let reporter: UsageReporter;

  beforeEach(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'usage'));
    await ensureControlPlaneSchema(pool);
    now = Date.UTC(2026, 10, 10);
    stripe = new FakeStripe(clock);
    customer = await new StripeProvider(STRIPE, { fetchImpl: stripe.fetch }).createCustomer({ login: 'acme', reference: 'r' });
    reporter = replica();
  });
  afterEach(async () => {
    await drop();
  });

  const owe = (id: string, micros: number, to = customer) =>
    pool.query(`INSERT INTO corellia_usage_outbox (id, job_id, run, org_id, customer_id, amount_micros, created_at) VALUES ($1, $1, 1, '1', $2, $3, $4)`, [id, to, micros, (now += 1)]);
  const sent = () => stripe.calls.filter((call) => call === SENDING).length;
  /** Lose something about the sending of usage, and nothing else. */
  const failSending = (how: 'lost' | 'unanswered') => {
    stripe.network = (call) => (call === SENDING ? how : null);
  };
  const heal = () => {
    stripe.network = () => null;
    stripe.refusal = null;
  };

  it('sends each charge once, whoever is sending', async () => {
    await owe('a', 1_500_000);
    await owe('b', 2_000_001);
    await Promise.all([reporter.report(), replica().report(), replica().report()]);
    await reporter.report();
    expect(stripe.usage).toEqual([
      { identifier: 'a', customer, micros: 1_500_000 },
      { identifier: 'b', customer, micros: 2_000_001 },
    ]);
    expect(await reporter.outstanding()).toEqual({ waiting: { count: 0, micros: 0, lastError: null }, unconfirmed: [] });
  });

  it('sends again after an answer that never came, backing off, and is counted once', async () => {
    await owe('a', 7);
    failSending('unanswered');
    await reporter.report();
    await reporter.report();
    expect(sent()).toBe(1);
    expect(await reporter.outstanding()).toMatchObject({ waiting: { count: 1, micros: 7, lastError: 'Stripe did not answer' } });

    heal();
    now += MINUTE;
    await reporter.report();
    expect(sent()).toBe(2);
    expect(stripe.usage).toHaveLength(1);
    expect((await reporter.outstanding()).waiting.count).toBe(0);
  });

  it('takes "already counted" for an answer', async () => {
    await owe('a', 7);
    stripe.usage.push({ identifier: 'a', customer, micros: 7 });
    await reporter.report();
    expect((await reporter.outstanding()).waiting.count).toBe(0);
    expect(stripe.usage).toHaveLength(1);
  });

  it('gives up rather than risk a second charge once the provider may have forgotten the first', async () => {
    await owe('a', 7);
    failSending('unanswered');
    await reporter.report();
    heal();
    now += 29 * DAY;
    await reporter.report();
    expect(sent()).toBe(1);
    expect(await reporter.outstanding()).toMatchObject({ waiting: { count: 0 }, unconfirmed: [{ id: 'a', customerId: customer, micros: 7 }] });
    await reporter.report();
    expect(sent()).toBe(1);
  });

  it('treats a crash between recording an attempt and hearing back as an attempt', async () => {
    await owe('a', 7);
    await pool.query('UPDATE corellia_usage_outbox SET sent_at = $1', [now - 29 * DAY]);
    await reporter.report();
    expect(sent()).toBe(0);
    expect((await reporter.outstanding()).unconfirmed).toHaveLength(1);
  });

  it('keeps a refused charge for as long as it takes, because it was certainly not counted', async () => {
    await owe('a', 7);
    stripe.refusal = (call) => (call === SENDING ? [400, { error: { code: 'archived_meter', message: 'The meter is archived' } }] : null);
    await reporter.report();
    expect((await reporter.outstanding()).waiting.lastError).toBe('Stripe answered 400: The meter is archived');
    heal();
    now += 40 * DAY;
    await reporter.report();
    expect(stripe.usage).toHaveLength(1);
  });

  it('does not let one charge it cannot send hold up the others', async () => {
    await owe('a', 7, 'cus_deleted');
    await owe('b', 8);
    await reporter.report();
    expect(stripe.usage).toMatchObject([{ identifier: 'b' }]);
    expect(await reporter.outstanding()).toMatchObject({ waiting: { count: 1, micros: 7 } });
  });

  it('sends nothing while the price would charge something else', async () => {
    await owe('a', 7);
    stripe.price = { ...stripe.price, currency: 'eur' };
    await expect(reporter.report()).rejects.toThrow(/STRIPE_PRICE_ID must be/);
    expect(sent()).toBe(0);
    expect((await pool.query('SELECT sent_at, attempts FROM corellia_usage_outbox')).rows).toEqual([{ sent_at: null, attempts: 0 }]);
  });
});
