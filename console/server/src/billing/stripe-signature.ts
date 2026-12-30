/**
 * Whether Stripe signed a webhook delivery, from its `Stripe-Signature` header:
 * `t=<unix seconds>,v1=<hex>`, with more than one `v1` while a secret is being
 * rolled and other entries that mean nothing here.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

/** How old, or how far ahead, a delivery may be. A captured one is useless after this. */
const TOLERANCE_MS = 5 * 60_000;

/** `body` is the request's bytes as they arrived: parsing and printing them again would change the signature. */
export function isSignedByStripe(secret: string, body: Uint8Array, header: string | undefined, now: number): boolean {
  const entries = (header ?? '').split(',').map((entry) => entry.trim().split('=', 2));
  const time = entries.find(([name]) => name === 't')?.[1];
  if (time === undefined || !/^\d{1,12}$/.test(time) || Math.abs(now - Number(time) * 1000) > TOLERANCE_MS) return false;
  const expected = createHmac('sha256', secret).update(`${time}.`).update(body).digest();
  return entries.some(([name, value]) => name === 'v1' && /^[0-9a-f]{64}$/i.test(value ?? '') && timingSafeEqual(expected, Buffer.from(value!, 'hex')));
}
