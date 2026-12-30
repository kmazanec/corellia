/**
 * Setting the deployment up: creating its GitHub App and naming its first admin.
 *
 * Both begin with `FRONT_DOOR_TOKEN`, which only someone with access to the host
 * can know, so a stranger who finds a fresh console first can do neither. The
 * proof is carried to the other side of GitHub in a sealed, short-lived cookie:
 * the person who signs in from that same browser becomes the factory admin.
 * Holding the token already is being the factory admin, so the claim hands over
 * nothing its holder did not have.
 */

import { createRoute, z } from '@hono/zod-openapi';
import type { Context } from 'hono';

import { appManifest, convertManifestCode, manifestFormAction } from '../identity/app-manifest.js';
import { randomToken } from '../identity/github-oauth.js';
import type { Identity } from '../identity/identity.js';
import { isTrustworthyOrigin } from '../identity/public-origin.js';
import { isAccountLogin } from '../identity/repo-slug.js';
import { refuse, requireMachine } from './authorization.js';
import { SIGN_IN_PATH } from './me-routes.js';
import { ErrorBody, refusals } from './schemas.js';
import { apiRouter } from './wire.js';

/** GitHub allows an hour for its side of the manifest flow. */
const APP_SETUP_TTL_MS = 60 * 60_000;
/** Long enough to authorize on GitHub, short enough that a borrowed browser is not left holding it. */
const ADMIN_CLAIM_TTL_MS = 15 * 60_000;

const taken = { content: { 'application/json': { schema: ErrorBody } }, description: 'This deployment already has a GitHub App' };

const beginApp = createRoute({
  method: 'post',
  path: '/setup/github-app',
  tags: ['setup'],
  summary: 'Begin creating the GitHub App: post `manifest` as a form field to `action`, from this browser',
  request: {
    body: {
      content: {
        'application/json': {
          schema: z
            .object({
              organization: z
                .string()
                .max(39)
                .refine(isAccountLogin, 'not a GitHub organization name')
                .optional()
                .openapi({ description: 'The organization to own the App; the personal account of whoever creates it when absent' }),
            })
            .openapi('CreateAppRequest'),
        },
      },
      required: true,
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: z.object({ action: z.string(), manifest: z.string() }).openapi('CreateAppForm') } },
      description: 'The form to submit to GitHub',
    },
    401: refusals[401],
    403: refusals[403],
    409: taken,
    503: refusals[503],
  },
});

const appCreated = createRoute({
  method: 'get',
  path: '/setup/github-app/callback',
  tags: ['setup'],
  summary: 'Where GitHub returns the browser after creating the App; continues to signing in',
  request: { query: z.object({ code: z.string().optional(), state: z.string().optional() }) },
  responses: { 302: { description: 'On to signing in, or back to the console with `?setup=<reason>` when it did not work' }, 503: refusals[503] },
});

const claimAdmin = createRoute({
  method: 'post',
  path: '/setup/claim',
  tags: ['setup'],
  summary: 'Make the next GitHub sign-in from this browser a factory admin',
  responses: {
    200: { content: { 'application/json': { schema: z.object({ signInUrl: z.string() }) } }, description: 'Continue by signing in' },
    401: refusals[401],
    403: refusals[403],
    503: refusals[503],
  },
});

/** The setup steps that need the operator token. */
export function setupRoutes(identity: Identity | undefined) {
  return apiRouter()
    .openapi(beginApp, async (c) => {
      requireMachine(c);
      const { ready, origin } = setupReady(c, identity);
      if ((await ready.apps.current()) !== null) return c.json({ error: 'this deployment already has a GitHub App' }, 409);
      const state = randomToken();
      ready.cookies.begin(c, 'app-setup', { state }, APP_SETUP_TTL_MS);
      return c.json({ action: manifestFormAction(state, c.req.valid('json').organization), manifest: JSON.stringify(appManifest(origin)) }, 200);
    })
    .openapi(claimAdmin, async (c) => {
      requireMachine(c);
      const { ready } = setupReady(c, identity);
      if ((await ready.apps.current()) === null) return refuse(503, 'there is no GitHub App to sign in with yet');
      ready.cookies.begin(c, 'admin-claim', {}, ADMIN_CLAIM_TTL_MS);
      return c.json({ signInUrl: SIGN_IN_PATH }, 200);
    });
}

/** GitHub's return from creating the App. The sealed cookie stands in for the operator token here. */
export function setupCallbackRoutes(identity: Identity | undefined) {
  return apiRouter().openapi(appCreated, async (c) => {
    const { ready } = setupReady(c, identity);
    const failed = (reason: 'expired' | 'taken' | 'unavailable') => c.redirect(`/?setup=${reason}`, 302);
    const flow = ready.cookies.finish(c, 'app-setup');
    const { code, state } = c.req.valid('query');
    if (flow === null || code === undefined || state !== flow.state) return failed('expired');
    if ((await ready.apps.current()) !== null) return failed('taken');
    try {
      if (!(await ready.apps.adopt(await convertManifestCode(code, ready.oauth.fetchImpl)))) return failed('taken');
    } catch (err) {
      console.error('[console] creating the GitHub App failed:', err instanceof Error ? err.message : 'unknown error');
      return failed('unavailable');
    }
    ready.cookies.begin(c, 'admin-claim', {}, ADMIN_CLAIM_TTL_MS);
    return c.redirect(SIGN_IN_PATH, 302);
  });
}

function setupReady(c: Context, identity: Identity | undefined): { ready: Identity; origin: string } {
  if (identity === undefined) return refuse(503, 'a GitHub App needs DATABASE_URL and CORELLIA_SECRET_KEY on the host');
  const origin = identity.originOf(c);
  if (!isTrustworthyOrigin(origin)) refuse(503, 'a GitHub App needs https: set CORELLIA_PUBLIC_URL to the address people open');
  c.header('cache-control', 'no-store');
  return { ready: identity, origin };
}
