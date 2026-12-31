/**
 * Signing in with GitHub and signing out.
 *
 * `GET /auth/login` sends the browser to GitHub; `GET /auth/callback` takes it
 * back, and only from the browser that left: the state and the PKCE verifier are
 * in a sealed cookie that no other browser holds. The session cookie is always a
 * new random value, whatever the browser arrived with.
 */

import { createRoute, z } from '@hono/zod-openapi';
import type { Context } from 'hono';

import { readUser } from '../identity/github-access.js';
import { CONSOLE_PATHS } from '../identity/app-manifest.js';
import type { GitHubApp } from '../identity/app-registry.js';
import { authorizeUrl, exchangeCode, OAuthRefused, randomToken } from '../identity/github-oauth.js';
import type { Identity } from '../identity/identity.js';
import { isTrustworthyOrigin, safeReturnPath } from '../identity/public-origin.js';
import { SESSION_TTL_MS } from '../identity/sessions.js';
import { refuse } from './authorization.js';
import { refusals } from './schemas.js';
import { apiRouter } from './wire.js';

/** How long someone may take on GitHub's authorization page. */
const SIGN_IN_TTL_MS = 10 * 60_000;

const redirect = { description: 'On to the next page', headers: z.object({ location: z.string() }) };

const login = createRoute({
  method: 'get',
  path: '/auth/login',
  tags: ['identity'],
  summary: 'Begin signing in with GitHub (a browser navigation, not an API call)',
  request: { query: z.object({ returnTo: z.string().optional().openapi({ description: 'A path on this console to land on afterwards' }) }) },
  responses: { 302: redirect, 404: refusals[404], 503: refusals[503] },
});

const callback = createRoute({
  method: 'get',
  path: '/auth/callback',
  tags: ['identity'],
  summary: 'Where GitHub returns the browser; sets the session cookie',
  request: { query: z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }) },
  responses: { 302: { ...redirect, description: 'To the console, with `?signin=<reason>` when it did not work' }, 404: refusals[404], 503: refusals[503] },
});

const logout = createRoute({
  method: 'post',
  path: '/auth/logout',
  tags: ['identity'],
  summary: 'End the session',
  responses: { 204: { description: 'Signed out' }, 401: refusals[401], 403: refusals[403] },
});

/** Why a sign-in did not work, as the console's own page is told it. */
type SignInFailure = 'declined' | 'expired' | 'refused' | 'unavailable';

/** The routes a browser uses before it has a session. */
export function signInRoutes(identity: Identity | undefined) {
  return apiRouter()
    .openapi(login, async (c) => {
      const { app, ready, origin } = await signInReady(c, identity);
      const flow = { state: randomToken(), verifier: randomToken() };
      ready.cookies.begin(c, 'oauth', { ...flow, returnTo: safeReturnPath(c.req.valid('query').returnTo) }, SIGN_IN_TTL_MS);
      return c.redirect(authorizeUrl(app, { ...flow, redirectUri: `${origin}${CONSOLE_PATHS.signInCallback}` }), 302);
    })
    .openapi(callback, async (c) => {
      const { app, ready, origin } = await signInReady(c, identity);
      const failed = (reason: SignInFailure) => c.redirect(`/?signin=${reason}`, 302);
      const flow = ready.cookies.finish(c, 'oauth');
      const { code, state, error } = c.req.valid('query');
      if (flow === null || state !== flow.state) return failed('expired');
      if (error !== undefined || code === undefined) return failed('declined');
      try {
        const tokens = await exchangeCode(app, { code, verifier: flow.verifier, redirectUri: `${origin}${CONSOLE_PATHS.signInCallback}` }, ready.oauth);
        const user = await readUser(tokens.accessToken, ready.oauth.fetchImpl);
        await ready.recordSignIn(user, ready.cookies.finish(c, 'admin-claim') !== null);
        const previous = ready.cookies.session(c);
        if (previous) await ready.sessions.closeCookie(previous);
        ready.cookies.setSession(c, await ready.sessions.open(user, tokens), SESSION_TTL_MS);
      } catch (err) {
        if (err instanceof OAuthRefused) return failed('refused');
        console.error('[console] sign-in failed:', err instanceof Error ? err.message : 'unknown error');
        return failed('unavailable');
      }
      return c.redirect(flow.returnTo, 302);
    });
}

/** Signing out sits behind authentication, which also refuses it from another site. */
export function signOutRoutes(identity: Identity | undefined) {
  return apiRouter().openapi(logout, async (c) => {
    const cookie = identity?.cookies.session(c);
    if (identity !== undefined && cookie) {
      await identity.sessions.closeCookie(cookie);
      identity.cookies.clearSession(c);
    }
    return c.body(null, 204);
  });
}

/** The App to sign in with, on an origin where a cookie and a code are safe to carry. */
async function signInReady(c: Context, identity: Identity | undefined): Promise<{ app: GitHubApp; ready: Identity; origin: string }> {
  const app = (await identity?.apps.current()) ?? null;
  if (identity === undefined || app === null) return refuse(404, 'this console has no GitHub App; it admits the operator token only');
  const origin = identity.originOf(c);
  if (!isTrustworthyOrigin(origin)) refuse(503, 'signing in needs https: set CORELLIA_PUBLIC_URL to the address people open');
  c.header('cache-control', 'no-store');
  return { app, ready: identity, origin };
}
