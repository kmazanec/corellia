/**
 * An org that pays for the operator's model key (ADR-063), from its first
 * payment method to its last invoice, against a fake Stripe.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CredentialedLink } from '../../../src/credentials/credentialed-link.js';
import { modelCall } from '../../../tests/substrate/job-queue-contract.js';
import { appendEvent, createSecretBox, PgCredentialProvider } from '../src/factory.js';
import { DB_URL, MINUTE, openConsole, ORIGIN, SECRET_KEY, type Browser, type ConsoleHarness } from './console-harness.js';
import { APP } from './fake-github.js';
import { STRIPE } from './fake-stripe.js';

const REPO = 'acme/widgets';
const HOUR = 60 * MINUTE;
const HOUSE_KEYS = { OPENROUTER_API_KEY: 'sk-or-house', ANTHROPIC_API_KEY: 'sk-ant-house' };

interface OrgBilling {
  status: string;
  reason: string | null;
  pays: boolean;
  markupPercent: number | null;
  offeredMarkupPercent: number | null;
  chargedUsd: number;
}

describe.skipIf(!DB_URL)('billing', () => {
  let console_: ConsoleHarness;
  let acme: string;
  let ada: Browser;

  const open = async (billing: boolean) => {
    console_ = await openConsole('billing', { billing });
    const { github, identity, signIn } = console_;
    const org = github.org('acme');
    acme = String(org.id);
    github.install(org, ['widgets']);
    github.allow(github.user('ada'), REPO, 'admin');
    github.setRole(github.user('ada'), org, 'admin');
    await identity.repos.enable((await identity.installations.covering(REPO))!, REPO, 'setup');
    ada = await signIn('ada');
  };
  beforeEach(() => open(true));
  afterEach(async () => {
    vi.restoreAllMocks();
    await console_.close();
  });

  const send = async (method: string, path: string, body?: unknown) => {
    const res = await ada.request(`/api/orgs/${acme}/${path}`, { method, ...(body === undefined ? {} : { body }) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const offer = (markupPercent: number) => console_.operator('/api/billing/markup', { method: 'PUT', body: { markupPercent } });
  const cap = (capUsd: number | null) => send('PUT', 'spend-cap', { capUsd });
  const checkout = (markupPercent = 20) => send('POST', 'billing/checkout', { markupPercent });
  const billing = async () => (await send('GET', 'billing')).body as unknown as OrgBilling;
  const customer = () => [...console_.stripe.customers.keys()].at(-1)!;
  const deliver = (delivery: { body: string; headers: Record<string, string> }) => console_.app.request('/api/billing/webhook', { method: 'POST', ...delivery });
  /** Stripe says something about the customer has changed. */
  const notify = async (object: unknown = console_.stripe.customers.get(customer())) => (await deliver(console_.stripe.delivery(object))).status;
  const setUp = async (capUsd = 100) => {
    await offer(20);
    await cap(capUsd);
    console_.stripe.complete((await checkout()).body['url'] as string);
    expect(await notify()).toBe(204);
  };
  const commission = async (over: object = {}) => {
    const res = await ada.request('/api/jobs', { method: 'POST', body: { title: 'Work', description: 'x', scope: ['src'], repo: REPO, ...over } });
    return { status: res.status, body: (await res.json()) as { error?: string; job?: { jobId: string } } };
  };
  const worker = async () => {
    const { github, link, now, pool } = console_;
    await link.register({ id: 'w1', repos: [REPO], host: 'box' });
    const provider = new PgCredentialProvider({ pool, box: createSecretBox(SECRET_KEY), hostAppKey: APP, houseKeys: HOUSE_KEYS, fetchImpl: github.fetch, now });
    return new CredentialedLink({ link, provider, recordKeySource: (...held) => link.recordKeySource(...held) });
  };
  /** Commission a job and run it, spending `usd`. */
  const run = async (usd: number) => {
    const { body } = await commission();
    const link = await worker();
    const claimed = (await link.claim('w1', [REPO]))!;
    expect(claimed.job.id).toBe(body.job!.jobId);
    await appendEvent(console_.pool, modelCall(claimed.job.id, usd), { jobId: claimed.job.id, workerId: 'w1' });
    await link.finish(claimed.job.id, 'w1', 'done');
    return claimed;
  };

  it('charges an org with no key of its own for the job it commissioned, at the rate it agreed to', async () => {
    const { identity, stripe } = console_;
    await offer(20);
    expect((await commission()).body.error).toMatch(/acme has no model API key: an admin of acme can add an OpenRouter key or a payment method/);
    await cap(10);
    const { body } = await checkout();
    expect(await billing()).toMatchObject({ status: 'unset', pays: false });
    stripe.complete(body['url'] as string);
    expect(await notify()).toBe(204);
    expect(await billing()).toMatchObject({ status: 'ready', pays: true, markupPercent: 20, chargedUsd: 0 });

    const claimed = await run(2.5);
    expect(claimed.credentials?.model).toMatchObject({ source: 'house', env: { OPENROUTER_API_KEY: 'sk-or-house' }, billed: { customerId: customer(), markupBps: 2_000 } });
    expect(claimed.job.input.spendCeilingUsd).toBeCloseTo(10 / 1.2, 5);
    expect(stripe.usage).toEqual([]);
    await identity.keepBillingCurrent();
    await identity.keepBillingCurrent();
    expect(stripe.usage).toHaveLength(1);
    expect(stripe.owes(customer())).toBeCloseTo(3);
    expect(await billing()).toMatchObject({ chargedUsd: 3 });
    expect((await send('GET', 'spend')).body).toMatchObject({ org: { capUsd: 10, spentUsd: 3, reservedUsd: 0 }, houseKey: { capUsd: null, spentUsd: 2.5 }, users: [{ login: 'ada', spentUsd: 3 }] });

    // The cap stops the next job before a bill can pass it.
    expect((await commission({ spendCeilingUsd: 6 })).body.error).toMatch(/acme's spend cap cannot fund this job: \$3\.00 of \$10\.00 spent this month, and the job may cost up to \$7\.20\. An admin of acme can raise it/);
    await run(7 / 1.2);
    expect((await commission()).body.error).toMatch(/\$10\.00 of \$10\.00 spent this month\./);
  });

  it('never bills an org with a key of its own, or one let use the key for free, card on file or not', async () => {
    const { identity, providers, stripe } = console_;
    await setUp();
    await identity.modelKeys.allowHouseKey(acme, true);
    expect(await billing()).toMatchObject({ status: 'ready', pays: false });
    expect((await run(5)).credentials?.model).toEqual({ source: 'house', keyId: null, env: HOUSE_KEYS });

    await identity.modelKeys.allowHouseKey(acme, false);
    await send('PUT', 'model-keys/openrouter', { key: providers.issue('sk-or-v1-acme-pays-for-its-own') });
    expect(await billing()).toMatchObject({ status: 'ready', pays: false });
    expect((await run(5)).credentials?.model?.source).toBe('org');

    // Neither is charged for later, once the org is billed.
    await ada.request(`/api/orgs/${acme}/model-keys/openrouter`, { method: 'DELETE' });
    await run(1);
    await identity.keepBillingCurrent();
    expect(stripe.owes(customer())).toBeCloseTo(1.2);
  });

  describe('setting it up', () => {
    it('needs a spend cap and the current markup, and leaves a cap in place while the org pays', async () => {
      await offer(20);
      expect(await checkout()).toMatchObject({ status: 409, body: { error: expect.stringMatching(/set a spend cap/) as string } });
      await cap(50);
      await offer(35);
      expect(await checkout(20)).toMatchObject({ status: 409, body: { error: expect.stringMatching(/35%: send that/) as string } });
      const { body } = await checkout(35);
      console_.stripe.complete(body['url'] as string);
      await notify();
      expect(await billing()).toMatchObject({ status: 'ready', markupPercent: 35 });
      expect(await cap(null)).toMatchObject({ status: 409 });
      expect(await cap(5)).toMatchObject({ status: 200 });
    });

    it('waits for a factory admin to offer a markup', async () => {
      await cap(50);
      expect(await checkout()).toMatchObject({ status: 409, body: { error: expect.stringMatching(/no markup is offered yet/) as string } });
      expect(console_.stripe.calls).toEqual([]);
    });

    it('goes back to the page already open, starts another once that has expired, and makes one customer and one subscription', async () => {
      const { stripe } = console_;
      await offer(20);
      await cap(50);
      const [one, two] = await Promise.all([checkout(), checkout()]);
      expect(one).toEqual(two);
      expect(await checkout()).toEqual(one);
      stripe.expire(one.body['url'] as string);
      const again = await checkout();
      expect(again.body['url']).not.toBe(one.body['url']);

      stripe.complete(again.body['url'] as string);
      expect(await Promise.all([notify(), notify(), notify()])).toEqual([204, 204, 204]);
      expect(stripe.customers.size).toBe(1);
      expect(stripe.subscriptions.size).toBe(1);
      // Invoices close with the month that caps are counted over.
      expect(stripe.subscriptionOf(customer()).anchor).toBe('1:0:0:0');
      expect(await checkout()).toMatchObject({ status: 409, body: { error: expect.stringMatching(/already set up/) as string } });
      expect((await send('POST', 'billing/portal')).body['url']).toBe(`https://billing.stripe.test/${customer()}`);
      // Whoever leaves either page is back on the org's own.
      expect(new Set(stripe.returnUrls)).toEqual(new Set([`${ORIGIN}/orgs/${acme}`]));
    });

    it('opens one page for two requests at once, however late one of them hears from the provider', async () => {
      const { stripe } = console_;
      await offer(20);
      await cap(50);
      stripe.expire((await checkout()).body['url'] as string);
      let release = () => {};
      const held = new Promise<null>((done) => (release = () => done(null)));
      let arrived = () => {};
      const slow = new Promise<void>((done) => (arrived = done));
      stripe.network = (call) => {
        if (!call.startsWith('GET /v1/checkout/sessions/')) return null;
        stripe.network = () => null;
        arrived();
        return held;
      };
      const late = checkout();
      await slow;
      const first = await checkout();
      release();
      expect(await late).toEqual(first);
    });

    it('is finished by looking at the page, where webhooks cannot arrive', async () => {
      await offer(20);
      await cap(50);
      console_.stripe.complete((await checkout()).body['url'] as string);
      expect(await billing()).toMatchObject({ status: 'ready' });
    });

    it('keeps an org on the markup it agreed to until it accepts another', async () => {
      await setUp();
      await offer(50);
      expect(await billing()).toMatchObject({ markupPercent: 20, offeredMarkupPercent: 50 });
      await run(1);
      expect(await send('PUT', 'billing/markup', { markupPercent: 20 })).toMatchObject({ status: 409 });
      expect(await send('PUT', 'billing/markup', { markupPercent: 50 })).toMatchObject({ status: 200 });
      await run(1);
      expect(await billing()).toMatchObject({ markupPercent: 50, chargedUsd: 2.7 });
    });

    it('refuses to start on a price that would charge anything but what is reported', async () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      console_.stripe.price = { ...console_.stripe.price, unit_amount_decimal: '1' };
      await offer(20);
      await cap(50);
      expect(await checkout()).toMatchObject({ status: 503, body: { error: expect.stringMatching(/a factory admin can find the reason/) as string } });
      expect(String(logged.mock.calls[0])).toMatch(/STRIPE_PRICE_ID must be an active price in US dollars/);
      expect(console_.stripe.customers.size).toBe(0);
    });
  });

  describe('an org that stops being able to pay', () => {
    beforeEach(() => setUp());

    it('runs nothing more on the billed key until it is put right', async () => {
      const { stripe, model } = console_;
      const { body } = await commission();
      stripe.subscriptionOf(customer()).status = 'past_due';
      await notify(stripe.subscriptionOf(customer()));
      expect(await billing()).toMatchObject({ status: 'stopped', reason: 'its last invoice is unpaid', pays: false });
      expect((await commission()).body.error).toMatch(/acme pays for the factory's model key, but its last invoice is unpaid/);
      expect(await (await worker()).claim('w1', [REPO])).toBeNull();
      await model.sync();
      expect(model.job(body.job!.jobId)).toMatchObject({ status: 'blocked' });

      stripe.subscriptionOf(customer()).status = 'active';
      await notify(stripe.subscriptionOf(customer()));
      expect((await commission()).status).toBe(201);
    });

    it('does not start again by itself after it cancels, and can be set up afresh', async () => {
      const { stripe } = console_;
      stripe.subscriptionOf(customer()).status = 'canceled';
      await notify(stripe.subscriptionOf(customer()));
      await notify();
      expect(await billing()).toMatchObject({ status: 'unset', pays: false, markupPercent: null });
      expect(stripe.subscriptions.size).toBe(1);
      stripe.complete((await checkout()).body['url'] as string);
      expect(await billing()).toMatchObject({ status: 'ready' });
      expect(stripe.customers.size).toBe(1);
    });

    it('starts over when its customer was deleted at the provider', async () => {
      const { stripe } = console_;
      const old = customer();
      stripe.customers.set(old, { ...stripe.customers.get(old)!, deleted: true });
      await notify({ object: 'customer', id: old });
      expect(await billing()).toMatchObject({ status: 'unset' });
      stripe.complete((await checkout()).body['url'] as string);
      expect(await billing()).toMatchObject({ status: 'ready' });
      expect(customer()).not.toBe(old);
    });

    it('is noticed within the hour when the webhook never comes', async () => {
      const { stripe, identity, advance, pool } = console_;
      stripe.subscriptionOf(customer()).status = 'unpaid';
      await identity.keepBillingCurrent();
      const status = async () => (await pool.query<{ status: string }>('SELECT status FROM corellia_org_billing')).rows[0]!.status;
      expect(await status()).toBe('ready');
      advance(HOUR + MINUTE);
      await identity.keepBillingCurrent();
      expect(await status()).toBe('stopped');
    });
  });

  describe('the webhook', () => {
    beforeEach(() => setUp());

    it('acts only on what Stripe signed, just now', async () => {
      const { stripe, now } = console_;
      const subscription = stripe.subscriptionOf(customer());
      subscription.status = 'past_due';
      const asked = stripe.calls.length;
      const { body, headers } = stripe.delivery(subscription);
      const forged = [
        { body, headers: {} },
        { body: `${body} `, headers },
        stripe.delivery(subscription, { secret: 'whsec_guessed' }),
        stripe.delivery(subscription, { at: now() - 6 * MINUTE }),
        stripe.delivery(subscription, { at: now() + 6 * MINUTE }),
      ];
      for (const delivery of forged) expect((await deliver(delivery)).status).toBe(401);
      expect(stripe.calls).toHaveLength(asked);
      expect(await billing()).toMatchObject({ status: 'ready' });
    });

    it('believes Stripe over the delivery, so a replayed old one changes nothing', async () => {
      const { stripe } = console_;
      const unpaid = stripe.delivery({ ...stripe.subscriptionOf(customer()), status: 'past_due' });
      expect((await deliver(unpaid)).status).toBe(204);
      expect((await deliver(unpaid)).status).toBe(204);
      expect(await billing()).toMatchObject({ status: 'ready' });
    });

    it('ignores customers it does not know, and asks for a redelivery when Stripe cannot be read', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await notify({ object: 'invoice', customer: 'cus_of_another_product' })).toBe(204);
      expect(await notify({ object: 'price', id: 'price_1' })).toBe(204);
      console_.stripe.network = () => 'lost';
      expect(await notify()).toBe(503);
      expect(await billing()).toMatchObject({ status: 'ready' });
    });
  });

  it('is off without a provider on the host: billing answers why, nothing calls out, and caps still work', async () => {
    await console_.close();
    await open(false);
    const paths = [
      ['GET', 'billing'],
      ['POST', 'billing/checkout', { markupPercent: 20 }],
      ['POST', 'billing/portal'],
      ['PUT', 'billing/markup', { markupPercent: 20 }],
    ] as const;
    for (const [method, path, body] of paths) {
      expect(await send(method, path, body)).toEqual({ status: 503, body: { error: 'this factory does not take payments: its host has no billing provider configured' } });
    }
    expect((await console_.operator('/api/billing')).status).toBe(503);
    expect((await offer(20)).status).toBe(503);
    expect((await deliver(console_.stripe.delivery({}))).status).toBe(503);

    // A card left on file from when billing was on buys nothing.
    await console_.pool.query(
      `INSERT INTO corellia_org_billing (org_id, reference, customer_id, status, markup_bps, agreed_by, agreed_at) VALUES ($1, 'r', 'cus_1', 'ready', 2000, 'ada', 0)`,
      [acme],
    );
    await cap(50);
    expect((await commission()).body.error).toMatch(/acme has no model API key/);
    await console_.identity.keepBillingCurrent();
    expect(console_.stripe.calls).toEqual([]);

    await console_.identity.modelKeys.allowHouseKey(acme, true);
    expect(await cap(0)).toMatchObject({ status: 200 });
    expect((await commission()).body.error).toMatch(/spend cap cannot fund this job/);
    expect(await cap(null)).toMatchObject({ status: 200 });
    expect((await commission()).status).toBe(201);
  });

  it('keeps its secrets out of answers, logs, and the database', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { pool, stripe, operator } = console_;
    await setUp();
    await run(1);
    stripe.refusal = () => [401, { error: { code: 'api_key_expired', message: `Expired API Key provided: ${STRIPE.secretKey}` } }];
    const failure = await console_.identity.keepBillingCurrent().then(() => null, (err: unknown) => String(err));
    const answers = [await send('POST', 'billing/portal'), await billing(), await (await operator('/api/billing')).json()];
    const rows = await Promise.all(['corellia_usage_outbox', 'corellia_org_billing', 'corellia_billing'].map(async (table) => (await pool.query(`SELECT * FROM ${table}`)).rows));
    const seen = JSON.stringify([failure, answers, rows, logged.mock.calls]);
    expect(seen).toContain('STRIPE_SECRET_KEY');
    for (const secret of [STRIPE.secretKey, STRIPE.webhookSecret]) expect(seen).not.toContain(secret);
  });
});
