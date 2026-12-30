/**
 * What GitHub itself calls: the webhook, and the page a browser returns to after
 * installing the App. Neither is trusted for what it says. The webhook must be
 * signed with the App's secret; the install redirect carries an installation id
 * anyone could have typed, so it is ignored and GitHub is asked instead.
 */

import { createRoute, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';

import type { Identity } from '../identity/identity.js';
import { isSignedBy, type Delivery } from '../identity/webhooks.js';
import type { PullRequestDelivery, PullRequestFollower } from '../pull-requests/pull-request-follower.js';
import type { GitHubSignals, SignalDelivery } from '../signals/github-signals.js';
import type { Identify } from './auth.js';
import { SIGN_IN_PATH } from './me-routes.js';
import { ErrorBody, refusals } from './schemas.js';
import { apiRouter } from './wire.js';

const WEBHOOK_MAX_BYTES = 5 * 1024 * 1024;

const json = { 'application/json': { schema: ErrorBody } };

const webhook = createRoute({
  method: 'post',
  path: '/github/webhook',
  tags: ['github'],
  summary: "GitHub's webhook, authenticated by its signature",
  request: { headers: z.object({ 'x-github-event': z.string().optional(), 'x-hub-signature-256': z.string().optional() }) },
  responses: {
    204: { description: 'Handled, or of no interest' },
    400: { content: json, description: 'The signed body is not JSON' },
    401: { content: json, description: 'Not signed by GitHub for this App' },
    404: refusals[404],
    413: { content: json, description: 'Larger than any delivery the console acts on' },
    503: refusals[503],
  },
});

const installed = createRoute({
  method: 'get',
  path: '/github/setup',
  tags: ['github'],
  summary: 'Where GitHub returns the browser after an install; re-reads what the user can reach',
  responses: { 302: { description: 'To the console, through sign-in when there is no session' } },
});

export function githubRoutes(identify: Identify, identity: Identity | undefined, signals?: GitHubSignals, pullRequests?: PullRequestFollower) {
  const router = apiRouter();
  router.use('/github/webhook', bodyLimit({ maxSize: WEBHOOK_MAX_BYTES, onError: (c) => c.json({ error: 'too large' }, 413) }));
  return router
    .openapi(webhook, async (c) => {
      const secret = (await identity?.apps.current())?.webhookSecret ?? null;
      if (identity === undefined || secret === null) return c.json({ error: 'webhooks are not configured' }, 404);
      const body = new Uint8Array(await c.req.arrayBuffer());
      if (!isSignedBy(secret, body, c.req.header('x-hub-signature-256'))) return c.json({ error: 'bad signature' }, 401);
      const delivery = parseDelivery(body);
      if (delivery === null) return c.json({ error: 'not a JSON object' }, 400);
      try {
        const event = c.req.header('x-github-event') ?? '';
        await identity.webhooks.handle(event, delivery);
        await pullRequests?.handle(event, delivery);
        await signals?.handle(event, delivery);
      } catch (err) {
        // Cached access is already expired and the poll will look again; only the re-read failed. Saying so lets the delivery be sent again.
        console.error('[console] webhook follow-up failed:', err instanceof Error ? err.message : 'unknown error');
        return c.json({ error: 'GitHub could not be read back; redeliver later' }, 503);
      }
      return c.body(null, 204);
    })
    .openapi(installed, async (c) => {
      const caller = await identify(c);
      if (caller === null || caller === 'rejected' || caller.user === null || identity === undefined) return c.redirect(SIGN_IN_PATH, 302);
      await identity.access.expireUser(caller.user.id);
      return c.redirect('/', 302);
    });
}

function parseDelivery(body: Uint8Array): (Delivery & SignalDelivery & PullRequestDelivery) | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
