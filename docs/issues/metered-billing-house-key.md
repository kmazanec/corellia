---
type: issue
title: "Metered billing — orgs run on the factory's own model key and are billed for usage"
description: As an alternative to bringing their own model API key, let an org run on the factory's house key and be billed for the measured spend, with per-org spend limits as part of the same feature. Captured as intent only; it follows org-model-api-keys.
tags: [operator-console, control-plane, billing, budgets, tenancy, orgs, cost]
timestamp: 2026-10-11
status: fixed-pending-live-proof
kind: idea
severity: low
---

# Metered billing — orgs run on the factory's own model key and are billed for usage

## Problem

[org-model-api-keys](org-model-api-keys.md) makes every outside org bring its own
model key, or be hand-granted the house key for free. That is enough to admit
orgs safely, but some orgs will want "just run it and bill us" rather than
managing a provider account. Offering that means charging for house-key usage.

## Evidence

- Raised by the operator while speccing org API keys (2026-10-11), explicitly as
  a separate, later feature.
- The factory already measures real dollar spend per tree from provider usage
  accounting (ADR-017), and the org-keys issue tags that spend with `org_id` and
  `key_source`. The metering source exists. Pricing, payment, and limits do not.

## Proposed direction

Rough, not a plan:

- A billing provider (Stripe is the obvious default) with a customer per org and
  usage-based metering. Report house-key spend per job as usage, with a markup
  set by the factory admin.
- A payment method on file becomes the third way an org gets a key: org key, or
  admin grant, or **billed house key**.
- **Spend limits are part of this feature** (decided 2026-10-11), not a separate
  iteration: per-org caps (and optionally per-user caps within an org) over a
  billing period, enforced at claim and against each job's dollar ceiling
  (ADR-017/033), so a runaway job or a stolen session cannot rack up an
  unbounded bill. Orgs on their own key can set the same caps for their own
  protection.
- Invoices, receipts, and plan tiers stay on the billing provider's side, not in
  the factory.

## Acceptance hint

An org with no key of its own adds a payment method, commissions a job, and sees
the job's metered cost appear on its billing-provider usage at the agreed rate.
An org over its cap is stopped by the budget, not by a surprise invoice.

## Resolution

**2026-12-30 — landed as an API; not yet run against Stripe.** The design is
[ADR-063](../adrs/ADR-063-spend-caps-and-metered-billing.md), the build
[iteration 28, slice 17](../iterations/2026-12-30-02-roadmap-wave/17-metered-billing-and-caps.md),
the setup [deploy.md §11](../deploy.md).

- **Caps** per org, per user in an org, and on an org's use of the house key, over a
  calendar month. They are enforced at claim, in each job's dollar ceiling, and up front
  when a job is commissioned. They need no billing, and bind orgs on their own key too.
- **The billed house key** comes after an org's own key and a factory admin's grant, so
  neither of those is ever billed. It requires a spend cap.
- **Usage** is owed in the transaction that stops a run, and reported to Stripe from there
  under an identifier that keeps a retry from counting twice.
- Off without the `STRIPE_*` variables on the console's host.

**The proof that remains** needs a Stripe account in test mode. The tests use a fake, written
from Stripe's documentation. Still to be seen for real:

- the whole flow: Checkout, the default payment method, the subscription, and the portal;
- an org's job showing on its Stripe usage, and then on an invoice, at the agreed markup;
- that usage from the part-month before the first 1st is invoiced;
- the answer Stripe gives to a repeated usage report;
- a signed delivery from Stripe reaching the webhook, and a failed payment stopping the org.

Caps, payment, and the markup have screens in the console
([28.18](../iterations/2026-12-30-02-roadmap-wave/18-console-settings-screens.md)).
