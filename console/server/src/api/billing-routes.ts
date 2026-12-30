/**
 * Paying for the operator's model key (ADR-063). A factory admin offers a
 * markup; an org's admins accept it and give the billing provider a payment
 * method on its own pages, so no card detail ever reaches the console.
 */

import type { Context } from 'hono';

import { createRoute, z } from '@hono/zod-openapi';

import { isPaying, type Billing, type OrgAccount, type RateProblem } from '../billing/billing.js';
import { BillingRefused, BillingUnavailable } from '../billing/provider.js';
import { toUsd } from '../factory.js';
import type { Identity } from '../identity/identity.js';
import { actorOf } from './actor.js';
import { refuse, requireFactoryAdmin, requireOrgAdmin, requireOrgMember } from './authorization.js';
import { BillingPage, FactoryBilling, MarkupRequest, OrgBilling } from './billing-schemas.js';
import { ErrorBody, refusals } from './schemas.js';
import { apiRouter } from './wire.js';

const json = <S extends z.ZodType>(schema: S, description: string) => ({ content: { 'application/json': { schema } }, description });

const orgId = z.string().min(1).openapi({ param: { name: 'orgId', in: 'path' }, description: 'The GitHub account id' });
const org = z.object({ orgId });
const markup = { content: { 'application/json': { schema: MarkupRequest } }, required: true };
const conflict = json(ErrorBody, 'The offered markup is another one, or something has to come first');

const readOrgBilling = createRoute({
  method: 'get',
  path: '/orgs/{orgId}/billing',
  tags: ['billing'],
  summary: "Whether an org pays for the operator's model key, and at what markup",
  request: { params: org },
  responses: { 200: json(OrgBilling, 'Billing'), ...refusals },
});

const checkout = createRoute({
  method: 'post',
  path: '/orgs/{orgId}/billing/checkout',
  tags: ['billing'],
  summary: 'Accept the offered markup and get the page where a payment method is entered',
  request: { params: org, body: markup },
  responses: { 200: json(BillingPage, 'Where to go'), ...refusals, 409: conflict },
});

const portal = createRoute({
  method: 'post',
  path: '/orgs/{orgId}/billing/portal',
  tags: ['billing'],
  summary: 'Get the page where an org changes its payment method and finds its invoices',
  request: { params: org },
  responses: { 200: json(BillingPage, 'Where to go'), ...refusals, 409: conflict },
});

const acceptMarkup = createRoute({
  method: 'put',
  path: '/orgs/{orgId}/billing/markup',
  tags: ['billing'],
  summary: 'Accept a newly offered markup, for jobs that start from now on',
  request: { params: org, body: markup },
  responses: { 200: json(MarkupRequest, 'Accepted'), ...refusals, 409: conflict },
});

const readFactoryBilling = createRoute({
  method: 'get',
  path: '/billing',
  tags: ['billing'],
  summary: 'The offered markup, and usage the billing provider has not confirmed',
  responses: { 200: json(FactoryBilling, 'Billing'), ...refusals },
});

const offerMarkup = createRoute({
  method: 'put',
  path: '/billing/markup',
  tags: ['billing'],
  summary: 'Set the markup orgs are offered. One that agreed to another keeps it until it accepts this one',
  request: { body: markup },
  responses: { 200: json(MarkupRequest, 'Offered'), ...refusals },
});

export function billingRoutes(identity: Identity | undefined) {
  const billing = () => identity?.billing ?? refuse(503, NOT_CONFIGURED);

  return apiRouter()
    .openapi(readOrgBilling, async (c) => {
      const { orgId } = c.req.valid('param');
      await requireOrgMember(c, orgId);
      const service = billing();
      // Reading the account may finish a setup, which decides whether the org pays.
      const account = await service.account(orgId);
      return c.json(await describe(service, orgId, account, await identity!.modelKeys.isBilled(orgId)), 200);
    })
    .openapi(checkout, async (c) => {
      const { orgId } = c.req.valid('param');
      await requireOrgAdmin(c, orgId);
      const service = billing();
      if ((await identity!.spendCaps.budget(orgId))?.org.capMicros === null) refuse(409, 'set a spend cap for the org first, so that its bill has a limit');
      const setup = { markupBps: toBps(c.req.valid('json').markupPercent), by: actorOf(c), returnUrl: orgPage(c, identity!, orgId) };
      const result = await asked(() => service.beginSetup(orgId, setup));
      if ('url' in result) return c.json({ url: result.url }, 200);
      switch (result.problem) {
        case 'no-org':
          return refuse(404, `no org ${orgId}`);
        case 'already-set-up':
          return refuse(409, 'billing is already set up: change the payment method on the billing portal');
        default:
          return refuseRate(result);
      }
    })
    .openapi(portal, async (c) => {
      const { orgId } = c.req.valid('param');
      await requireOrgAdmin(c, orgId);
      const service = billing();
      const url = await asked(() => service.portalUrl(orgId, orgPage(c, identity!, orgId)));
      return url === null ? refuse(409, 'billing is not set up for this org') : c.json({ url }, 200);
    })
    .openapi(acceptMarkup, async (c) => {
      const { orgId } = c.req.valid('param');
      await requireOrgAdmin(c, orgId);
      const { markupPercent } = c.req.valid('json');
      const result = await billing().accept(orgId, toBps(markupPercent), actorOf(c));
      if (result === 'accepted') return c.json({ markupPercent }, 200);
      return result === 'not-set-up' ? refuse(409, 'billing is not set up for this org') : refuseRate(result);
    })
    .openapi(readFactoryBilling, async (c) => {
      await requireFactoryAdmin(c);
      const offered = await billing().offeredBps();
      const { waiting, unconfirmed } = await identity!.usage!.outstanding();
      const shown = {
        markupPercent: toPercent(offered),
        waiting: { count: waiting.count, usd: toUsd(waiting.micros), lastError: waiting.lastError },
        unconfirmed: unconfirmed.map(({ micros, ...usage }) => ({ ...usage, usd: toUsd(micros) })),
      };
      return c.json(shown, 200);
    })
    .openapi(offerMarkup, async (c) => {
      await requireFactoryAdmin(c);
      const { markupPercent } = c.req.valid('json');
      await billing().offer(toBps(markupPercent), actorOf(c));
      return c.json({ markupPercent }, 200);
    });
}

export const NOT_CONFIGURED = 'this factory does not take payments: its host has no billing provider configured';

async function describe(billing: Billing, orgId: string, account: OrgAccount | null, pays: boolean): Promise<z.infer<typeof OrgBilling>> {
  return {
    status: account?.status ?? 'unset',
    reason: account?.statusReason ?? null,
    pays,
    markupPercent: isPaying(account) ? toPercent(account!.markupBps) : null,
    offeredMarkupPercent: toPercent(await billing.offeredBps()),
    chargedUsd: toUsd(await billing.chargedMicros(orgId)),
    checkedAt: account !== null && account.readAt > 0 ? account.readAt : null,
  };
}

/** Run something that asks the billing provider, turning its failures into an answer that names no internals. */
async function asked<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (err) {
    if (err instanceof BillingUnavailable) return refuse(503, 'the billing provider did not answer; try again shortly');
    if (!(err instanceof BillingRefused)) throw err;
    console.error('[console] the billing provider refused a request:', err.message);
    return refuse(503, 'the billing provider refused the request; a factory admin can find the reason in the console\'s log');
  }
}

function refuseRate(problem: RateProblem): never {
  if (problem.problem === 'no-rate') return refuse(409, 'no markup is offered yet: a factory admin has to set one');
  return refuse(409, `the markup on offer is ${toPercent(problem.offeredBps)}%: send that to accept it`);
}

/** The org's page in the console, where someone coming back from the billing provider sees how the org now stands. */
const orgPage = (c: Context, identity: Identity, orgId: string): string => `${identity.originOf(c)}/orgs/${encodeURIComponent(orgId)}`;

const toBps = (percent: number): number => Math.round(percent * 100);

function toPercent(bps: number): number;
function toPercent(bps: number | null): number | null;
function toPercent(bps: number | null): number | null {
  return bps === null ? null : bps / 100;
}
