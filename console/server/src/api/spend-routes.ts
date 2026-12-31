/**
 * Spend caps and what has been spent against them (ADR-063). An org's admins cap
 * the org and its users; a factory admin limits what the org spends on the
 * operator's key. None of it needs billing to be set up.
 */

import type { Context } from 'hono';

import { createRoute, z } from '@hono/zod-openapi';

import { spendPeriod, toUsd, type SpendLine as Line } from '../factory.js';
import { isPaying } from '../billing/billing.js';
import type { Identity } from '../identity/identity.js';
import type { CapChange, SpendCaps } from '../settings/spend-caps.js';
import { actorOf } from './actor.js';
import type { ApiEnv } from './auth.js';
import { refuse, requireFactoryAdmin, requireOrgAdmin, requireOrgMember } from './authorization.js';
import { OrgSpend, SpendCapRequest, type SpendLine } from './billing-schemas.js';
import { ErrorBody, OrgId, refusals } from './schemas.js';
import { apiRouter } from './wire.js';

const json = <S extends z.ZodType>(schema: S, description: string) => ({ content: { 'application/json': { schema } }, description });

const login = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}(?:\[bot\])?$/, 'not a GitHub login')
  .openapi({ param: { name: 'login', in: 'path' }, description: 'The GitHub login, in any case, of somebody who has signed in here. The cap is on their account and stays on it when the login changes' });
const body = { content: { 'application/json': { schema: SpendCapRequest } }, required: true };

const readSpend = createRoute({
  method: 'get',
  path: '/orgs/{orgId}/spend',
  tags: ['spend'],
  summary: "An org's caps and spend this month",
  request: { params: z.object({ orgId: OrgId }) },
  responses: { 200: json(OrgSpend, 'Spend'), ...refusals },
});

const capOrg = createRoute({
  method: 'put',
  path: '/orgs/{orgId}/spend-cap',
  tags: ['spend'],
  summary: "Cap what all of an org's jobs spend a month. Jobs already running keep the ceiling they were given",
  request: { params: z.object({ orgId: OrgId }), body },
  responses: { 200: json(SpendCapRequest, 'Set'), ...refusals, 409: json(ErrorBody, 'The org is billed, so it needs a cap') },
});

const capUser = createRoute({
  method: 'put',
  path: '/orgs/{orgId}/user-spend-caps/{login}',
  tags: ['spend'],
  summary: 'Cap what the jobs one user commissions for an org spend a month',
  request: { params: z.object({ orgId: OrgId, login }), body },
  responses: { 200: json(SpendCapRequest, 'Set'), ...refusals, 422: json(ErrorBody, 'Nobody with this login has signed in, so there is no account to cap') },
});

const capHouseKey = createRoute({
  method: 'put',
  path: '/orgs/{orgId}/house-key-spend-cap',
  tags: ['spend'],
  summary: "Limit what an org spends a month on the operator's model key, at the provider's price",
  request: { params: z.object({ orgId: OrgId }), body },
  responses: { 200: json(SpendCapRequest, 'Set'), ...refusals },
});

export function spendRoutes(identity: Identity | undefined, now: () => number) {
  const caps = () => identity?.spendCaps ?? refuse(503, 'spend caps need DATABASE_URL and CORELLIA_SECRET_KEY on the host');

  /** Apply one change to an org's caps, under the caller's name, and answer with it. */
  const change = async (c: Context<ApiEnv>, id: string, capUsd: number | null, set: (caps: SpendCaps, change: CapChange) => Promise<boolean>) => {
    if (!(await set(caps(), { capUsd, by: actorOf(c) }))) refuse(404, `no org ${id}`);
    return c.json({ capUsd }, 200);
  };

  return apiRouter()
    .openapi(readSpend, async (c) => {
      const { orgId } = c.req.valid('param');
      const membership = await requireOrgMember(c, orgId);
      const budget = (await caps().budget(orgId)) ?? refuse(404, `no org ${orgId}`);
      const { factoryAdmin, user } = c.get('caller');
      const seesEveryone = factoryAdmin || membership?.role === 'admin';
      const logins = await caps().loginsOf(budget);
      const { org, house } = budget;
      const users = [...budget.users]
        .filter(([userId]) => seesEveryone || userId === user?.id)
        .map(([userId, line]) => ({ login: logins.get(userId) ?? userId, userId, ...inDollars(line) }))
        .sort((a, b) => a.login.localeCompare(b.login));
      return c.json({ period: spendPeriod(now()), org: inDollars(org), houseKey: inDollars(house), users }, 200);
    })
    .openapi(capOrg, async (c) => {
      const { orgId } = c.req.valid('param');
      await requireOrgAdmin(c, orgId);
      const { capUsd } = c.req.valid('json');
      if (capUsd === null && isPaying((await identity?.billing?.account(orgId)) ?? null)) {
        refuse(409, 'an org with billing set up needs a spend cap: raise it instead of lifting it');
      }
      return change(c, orgId, capUsd, (caps, to) => caps.capOrg(orgId, to));
    })
    .openapi(capUser, async (c) => {
      const { orgId, login } = c.req.valid('param');
      await requireOrgAdmin(c, orgId);
      const userId =
        (await caps().userCalled(login)) ??
        refuse(422, `nobody called ${login} has signed in to this console, so there is no account to cap; a cap can be set once they have`);
      return change(c, orgId, c.req.valid('json').capUsd, (caps, to) => caps.capUser(orgId, userId, to));
    })
    .openapi(capHouseKey, async (c) => {
      const { orgId } = c.req.valid('param');
      // Whoever cannot see the org is told so before being told who may do this.
      await requireOrgMember(c, orgId);
      await requireFactoryAdmin(c);
      return change(c, orgId, c.req.valid('json').capUsd, (caps, to) => caps.capHouse(orgId, to));
    });
}

const inDollars = ({ capMicros, spentMicros, reservedMicros }: Line): z.infer<typeof SpendLine> => ({
  capUsd: capMicros === null ? null : toUsd(capMicros),
  spentUsd: toUsd(spentMicros),
  reservedUsd: toUsd(reservedMicros),
});
