/**
 * The shapes of spend caps and billing (ADR-063). Amounts on the wire are
 * dollars; the markup is a percentage. Both are whole micro-dollars and
 * hundredths of a percent once they are stored.
 */

import { z } from '@hono/zod-openapi';

const CAP_MAX_USD = 1_000_000;
const MARKUP_MAX_PERCENT = 1_000;

// ── Spend caps ──────────────────────────────────────────────────────────────

const capUsd = z.number().min(0).max(CAP_MAX_USD).nullable().openapi({ description: 'Dollars per calendar month (UTC); 0 stops all spend, null lifts the cap' });

export const SpendCapRequest = z.strictObject({ capUsd }).openapi('SpendCapRequest');

export const SpendLine = z
  .object({
    capUsd: z.number().nullable(),
    spentUsd: z.number().openapi({ description: 'By jobs that have stopped' }),
    reservedUsd: z.number().openapi({ description: 'What running jobs may still spend' }),
  })
  .openapi('SpendLine');

export const OrgSpend = z
  .object({
    period: z.object({ start: z.number().int(), end: z.number().int() }).openapi({ description: 'The month these figures are for; ms since epoch' }),
    org: SpendLine.openapi({ description: "Everything the org's jobs spend, with the markup when it is billed" }),
    houseKey: SpendLine.openapi({ description: "What they spend on the operator's model key, at the provider's price. A factory admin sets this limit" }),
    users: z.array(SpendLine.extend({ login: z.string(), userId: z.string().openapi({ description: "GitHub's id for the account, which a new login does not change" }) })).openapi({
      description: 'By who commissioned the job: everyone for an admin, otherwise only the caller',
    }),
  })
  .openapi('OrgSpend');

// ── Billing ─────────────────────────────────────────────────────────────────

const markupPercent = z
  .number()
  .min(0)
  .max(MARKUP_MAX_PERCENT)
  .multipleOf(0.01)
  .openapi({ description: "Added to the model provider's price", example: 20 });

export const MarkupRequest = z.strictObject({ markupPercent }).openapi('MarkupRequest');

export const OrgBilling = z
  .object({
    status: z.enum(['unset', 'ready', 'stopped']).openapi({ description: '`ready` once there is a payment method on file and the org is in good standing' }),
    reason: z.string().nullable().openapi({ description: 'What has to be put right, when `stopped`' }),
    pays: z.boolean().openapi({
      description: "Whether the org's next job would be billed. Never while it has a model key of its own or may use the operator's for free",
    }),
    markupPercent: z.number().nullable().openapi({ description: 'What the org has agreed to' }),
    offeredMarkupPercent: z.number().nullable().openapi({ description: 'What it would agree to now; null until a factory admin sets it' }),
    chargedUsd: z.number().openapi({ description: 'Charged for jobs that stopped this month' }),
    checkedAt: z.number().int().nullable().openapi({ description: 'When the billing provider was last asked' }),
  })
  .openapi('OrgBilling');

export const BillingPage = z.object({ url: z.string() }).openapi('BillingPage', { description: "A page on the billing provider's site to send the browser to" });

export const FactoryBilling = z
  .object({
    markupPercent: z.number().nullable(),
    waiting: z
      .object({ count: z.number().int(), usd: z.number(), lastError: z.string().nullable() })
      .openapi({ description: 'Usage the billing provider has not taken yet' }),
    unconfirmed: z
      .array(z.object({ id: z.string(), jobId: z.string(), orgId: z.string(), customerId: z.string(), usd: z.number(), sentAt: z.number().int() }))
      .openapi({ description: 'Usage that may or may not have been taken, and is not sent again. Look each up by its id at the provider' }),
  })
  .openapi('FactoryBilling');
