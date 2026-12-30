/**
 * The orgs that installed the App. A user is shown the ones they belong to; a
 * factory admin is shown all of them, listed from GitHub on demand so the answer
 * is right even where webhooks cannot arrive.
 */

import { createRoute, z } from '@hono/zod-openapi';

import type { Identity } from '../identity/identity.js';
import { refuse, viewFor } from './authorization.js';
import { Org, refusals } from './schemas.js';
import { apiRouter, wire } from './wire.js';

/** A listing this recent is reused, so refreshing the page does not spend the App's rate limit. */
const LISTING_FRESH_MS = 60_000;

const listOrgs = createRoute({
  method: 'get',
  path: '/orgs',
  tags: ['identity'],
  summary: 'Orgs that installed the App: all of them for a factory admin, otherwise the caller\'s own',
  responses: {
    200: { content: { 'application/json': { schema: z.object({ orgs: z.array(Org) }) } }, description: 'Orgs' },
    401: refusals[401],
    503: refusals[503],
  },
});

export function orgsRoutes(identity: Identity | undefined) {
  return apiRouter().openapi(listOrgs, async (c) => {
    const view = await viewFor(c);
    if (!view.factoryAdmin || identity === undefined) return c.json({ orgs: view.orgs.map(orgOnly) }, 200);
    await identity.installations.sync(LISTING_FRESH_MS).catch(() => refuse(503, 'GitHub could not list the installations; try again shortly'));
    const orgs = (await identity.installations.list()).map((org) => ({ ...orgOnly(org), houseKeyAllowed: org.houseKeyAllowed }));
    return c.json({ orgs: wire(z.array(Org), orgs) }, 200);
  });
}

const orgOnly = ({ id, login, accountType, status }: z.infer<typeof Org>): z.infer<typeof Org> => ({ id, login, accountType, status });
