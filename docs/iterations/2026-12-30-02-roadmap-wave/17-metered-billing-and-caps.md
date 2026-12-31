---
type: iteration
title: "28.17 — Spend caps, and metered billing on the house key"
description: Monthly spend caps on orgs, their users, and their use of the operator's key, enforced at claim and in each job's ceiling; and a third way to a model key, where an org with a payment method pays the reported cost of its jobs plus a markup through Stripe. Server and API only, off without the provider's settings.
tags: [billing, budgets, control-plane, worker, orgs, credentials, stripe, tenancy, security, cost, adr-063]
timestamp: 2026-12-30
status: landed; live proof pending
---

# 28.17 — Spend caps and metered billing

Decision: [ADR-063](../../adrs/ADR-063-spend-caps-and-metered-billing.md). Issue:
[metered-billing-house-key](../../issues/metered-billing-house-key.md). Setup:
[deploy.md §11](../../deploy.md).

## What landed

| Piece | Where |
|---|---|
| The arithmetic of caps, pure, in micro-dollars | `src/substrate/spend-caps.ts`, `micro-dollars.ts` |
| The `spend-cap` hold and the lowered ceiling | `src/substrate/claim-rules.ts` |
| Budgets read from Postgres | `src/substrate/pg-org-budgets.ts` |
| Settling a run's spend, and what is owed for it | `src/substrate/pg-spend-ledger.ts` |
| Own key, free grant, or billed: one decision | `src/credentials/model-key.ts`, `billing-standing.ts` |
| Accounts, the offered markup, the webhook's follow-up | `console/server/src/billing/billing.ts` |
| Sending what is owed | `console/server/src/billing/usage-reporter.ts` |
| The provider seam and the Stripe adapter | `console/server/src/billing/provider.ts`, `stripe-*.ts` |
| Caps and billing routes, and the webhook | `console/server/src/api/{spend,billing,billing-webhook}-routes.ts` |
| Refusing a commission the caps could never fund | `console/server/src/api/commission-gate.ts` |

## Settled while building

- **Billing requires an org spend cap**, and the rule lives with the org's billing standing, not
  only in the routes. Checked in the routes alone, a cap lifted while billing was switched off
  would have left an unlimited bill once it was switched back on.
- A claim now also frees lapsed jobs on other repos of an org that has work waiting, because
  what they hold of its caps may be what that work waits for.
- A failed run is charged and one the factory cut short is not.
- `corellia_orgs.cap_usd`, a column nothing reads, was left alone.

## Proof

All hermetic, against a fake Stripe that enforces what the adapter relies on: the key, the
encoding of each API namespace, idempotency keys, and repeated identifiers.

- `console/server/test/billing.test.ts` walks the acceptance hint: an org with no key adds a
  payment method, commissions a job, a worker runs it on the house key, and $2.50 of
  reported cost becomes $3.00 of usage at a 20% markup. The cap then stops the next job.
- `usage-reporter.test.ts`: three reporters at once, lost answers, a crash mid-send, refusals,
  and the end of the provider's memory.
- `tests/substrate/pg-spend-ledger.test.ts`: each way a run can end, switches between keys, and
  stop, spend, and debt landing together or not at all.
- `tests/substrate/spend-cap-contract.ts` holds the in-memory and Postgres queues to the same
  caps. `spend-access.test.ts` covers who may do what on every route.

## What remains

- A run against a real Stripe account in test mode. The ADR and the issue list what only that
  can show.
- Screens for caps and billing.
