/**
 * `GET /me`: who the caller is and how this console admits people. Open to
 * everyone, because a page needs it to decide which door to show; an anonymous
 * caller learns only the admission mode and the App's public links.
 */

import { createRoute, z } from '@hono/zod-openapi';

import type { Identity } from '../identity/identity.js';
import type { Identify } from './auth.js';
import { viewFor } from './authorization.js';
import { OrgMembership, refusals } from './schemas.js';
import { apiRouter, wire } from './wire.js';

export const SIGN_IN_PATH = '/api/auth/login';

export const Me = z
  .object({
    mode: z.enum(['bearer', 'github']).openapi({
      description: '`bearer`: only the operator token is accepted. `github`: a GitHub App is configured, so people sign in with GitHub and the token is for machines',
    }),
    viewer: z
      .object({
        kind: z.enum(['machine', 'user']),
        user: z.object({ id: z.string(), login: z.string() }).nullable().openapi({ description: 'The GitHub user; null for the operator token' }),
        factoryAdmin: z.boolean(),
        orgs: z.array(OrgMembership).openapi({ description: 'Orgs that installed the App and that this user can reach' }),
      })
      .nullable()
      .openapi({ description: 'Null when not signed in' }),
    signInUrl: z.string().nullable().openapi({ description: 'Where "Sign in with GitHub" leads; add `?returnTo=/path` to land somewhere else' }),
    installUrl: z.string().nullable().openapi({ description: 'Where "Grant access" leads: the App\'s install page on GitHub' }),
    canCreateApp: z.boolean().openapi({ description: 'Whether the operator token could create the GitHub App now' }),
  })
  .openapi('Me');

const getMe = createRoute({
  method: 'get',
  path: '/me',
  tags: ['identity'],
  summary: 'The caller, their orgs and roles, and how this console admits people',
  responses: {
    200: { content: { 'application/json': { schema: Me } }, description: 'The caller' },
    401: refusals[401],
    503: refusals[503],
  },
});

export function meRoutes(identify: Identify, identity: Identity | undefined) {
  return apiRouter().openapi(getMe, async (c) => {
    c.header('cache-control', 'private, no-store');
    const caller = await identify(c);
    if (caller === 'rejected') return c.json({ error: 'unauthorized' }, 401);
    const app = (await identity?.apps.current()) ?? null;
    if (caller !== null) c.set('caller', caller);
    const viewer = caller === null ? null : { kind: caller.kind, user: caller.user, factoryAdmin: caller.factoryAdmin, orgs: (await viewFor(c)).orgs };
    const me = {
      mode: app === null ? 'bearer' : 'github',
      viewer,
      signInUrl: app === null ? null : SIGN_IN_PATH,
      installUrl: app === null ? null : `https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new`,
      canCreateApp: identity !== undefined && app === null,
    };
    return c.json(wire(Me, me), 200);
  });
}
