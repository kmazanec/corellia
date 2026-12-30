/**
 * What the billing provider itself calls. A delivery must carry the provider's
 * signature over exactly the bytes that arrived, and even then it is believed
 * only about which customer to look at again (ADR-063).
 */

import { createRoute } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';

import type { Identity } from '../identity/identity.js';
import { NOT_CONFIGURED } from './billing-routes.js';
import { ErrorBody, refusals } from './schemas.js';
import { apiRouter } from './wire.js';

const PATH = '/billing/webhook';
const WEBHOOK_MAX_BYTES = 1024 * 1024;

const json = { 'application/json': { schema: ErrorBody } };

const webhook = createRoute({
  method: 'post',
  path: PATH,
  tags: ['billing'],
  summary: "The billing provider's webhook, authenticated by its signature",
  responses: {
    204: { description: 'Handled, or of no interest' },
    400: { content: json, description: 'The signed body is not JSON' },
    401: { content: json, description: 'Not signed by the provider, or signed too long ago' },
    413: { content: json, description: 'Larger than any delivery the console acts on' },
    503: refusals[503],
  },
});

export function billingWebhookRoutes(identity: Identity | undefined) {
  const router = apiRouter();
  router.use(PATH, bodyLimit({ maxSize: WEBHOOK_MAX_BYTES, onError: (c) => c.json({ error: 'too large' }, 413) }));
  return router.openapi(webhook, async (c) => {
    const billing = identity?.billing ?? null;
    if (billing === null) return c.json({ error: NOT_CONFIGURED }, 503);
    const body = new Uint8Array(await c.req.arrayBuffer());
    try {
      const outcome = await billing.delivered({ body, header: (name) => c.req.header(name) });
      if (outcome === 'forged') return c.json({ error: 'bad signature' }, 401);
      if (outcome === 'unreadable') return c.json({ error: 'not JSON' }, 400);
    } catch (err) {
      // Nothing was recorded, so saying so gets the delivery sent again.
      console.error('[console] billing webhook follow-up failed:', err instanceof Error ? err.message : 'unknown error');
      return c.json({ error: 'the billing provider could not be read back; redeliver later' }, 503);
    }
    return c.body(null, 204);
  });
}
