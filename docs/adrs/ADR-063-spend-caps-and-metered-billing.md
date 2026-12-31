---
type: adr
title: "ADR-063: spend caps bind every org's jobs, and an org may pay to use the factory's model key"
description: An org either brings its own model key or is let onto the operator's for free, and nothing limits what its jobs spend in total. Add monthly caps on an org, on each person in it, and on its use of the operator's key, enforced where jobs are claimed and in each job's own ceiling, with running jobs' ceilings held as if spent. Add a third way to a key. An org with a payment method on file runs on the operator's and is charged the reported cost of each run plus a markup, through a billing seam with a Stripe adapter. What is owed is written in the transaction that stops the run and reported from there. Off unless the host has the provider's settings.
tags: [adr, billing, budgets, control-plane, worker, orgs, credentials, stripe, tenancy, security, cost, adr-017, adr-033, adr-051, adr-053, adr-056]
timestamp: 2026-12-30T18:00:00-05:00
---

# ADR-063: spend caps and metered billing on the factory's key

**Status:** Accepted (built; not yet run against a real Stripe account) · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (additive: `JobHoldReason` `spend-cap`, `BilledTerms`, `ModelCredential.billed`, tables and columns in the control-plane schema)
**Relates to:** ADR-017/033 (the per-tree dollar ceiling), ADR-051 (control plane and
workers), ADR-053 (per-job credentials), ADR-054 (the commission gate), ADR-056
(claim rules, the standing envelope)

## Context

An org's job runs on the org's own model key, or on the operator's when a factory
admin allows it for free (ADR-053). Some orgs want neither: "just run it and bill us".

Nothing bounds an org's total either. Each job has a dollar ceiling (ADR-017), but a
stolen session, or a script in a loop, can commission any number of jobs. That matters
to an org on its own key, to the operator when the key is free, and most to an org that
gets an invoice. So the caps come first, and work without billing.

## Decision

### Money is whole micro-dollars

Everything stored or added up is an integer number of millionths of a dollar. A markup is
stored in hundredths of a percent. Dollars and percentages appear only in the API and where
a provider reports a cost. A charge is rounded down, once per run.

### Three caps, over the calendar month in UTC

| Cap | Set by | Counts |
|---|---|---|
| the org's | an org admin | what all its jobs spend, markup included |
| one user's, in that org | an org admin | what the jobs they commissioned or approved spend, markup included |
| the org's use of the operator's key | a factory admin | what its jobs spend on that key, at cost |

- **A user is their GitHub account id.** The login is for display, so renaming an account
  leaves its cap and its spend where they were. A cap is set by login, which must be that of
  someone who has signed in; any other is refused, since it would bind nobody. The operator
  token's jobs have no user.
- **Spend counts in the month its run stops.** Nothing is added up while a job runs.
- **A running job holds its whole ceiling**, on every repo, until it is settled, even if its
  lease has lapsed. Otherwise N workers could each spend the same remainder.
- **A job's ceiling is for the job, not for each run.** A job runs again after an answer, a
  lost worker, or an outage, and each run gets what the earlier ones left, in an org or not
  (`src/substrate/job-ceiling.ts`). With under a cent left it ends as `blocked`, saying what
  was spent and to commission the rest as a new job. An improvement job that names no
  ceiling is bounded by its repo's envelope instead.
- **At claim**, a new job that names a ceiling needs all of it. One that names none takes the
  default or whatever is left, and so does one that has run before. Too little left is
  the hold `spend-cap`, a rule beside the envelope's (`src/substrate/claim-rules.ts`).
- **While running**, the job's ceiling is the lesser of what is left of its own and what the caps leave, so it
  can pass a cap by at most the calls in flight when it reaches the ceiling (ADR-033).
  Lowering a cap does not stop a job that is running.
- **At commission**, and when a proposal is accepted (ADR-055), a job the caps could not fund
  with nothing else running is refused with the figures and who can raise the cap. One that only has to wait is queued.
- A call whose cost the provider did not report counts at the engine's worst-case price.

### Whose key: own, then free, then billed

`modelKeyChoice` (`src/credentials/model-key.ts`) is the one place that decides, for the
control plane and the worker alike. An org's own key wins, then a factory admin's grant,
then billing. So neither an org with a key nor one with a grant is ever billed, whatever
is on file. The billed key needs all of: billing configured on the host, a subscription in
good standing, a payment method, an agreed markup, and an org spend cap. The cap is
required because without it the bill has no limit.

Workers never talk to the billing provider. The control plane writes what the provider last
said, and at each start whether the host has a provider at all.

A billed job gets only the OpenRouter key, because OpenRouter reports what each call cost.

### What a run is charged

| How the run ended | Charged | Counts against caps |
|---|---|---|
| done, failed, blocked, or parked | reported cost + markup | yes, as charged |
| its worker died, its lease lapsed, its worker shut down, or an outage put it off (ADR-053) | nothing | yes, at cost |
| cancelled before a worker took it | nothing | nothing was spent |

A failed job is charged: the calls were made on the org's behalf, and the factory's gates
refusing the result is part of what it sells. A run the factory cut short is not, because it
delivered nothing and stopping was not the org's doing. The operator absorbs that cost. The
retry is a run of its own and is charged for its own calls only.

**A switch never back-bills.** The customer and markup are fixed per run, when its key is
resolved, along with the position of the event log. Only calls logged after that point by
that run's own worker are charged, and never more than the job has spent beyond its earlier
runs.

### Owed in the transaction, reported afterwards

Stopping a job writes one `corellia_spend` row and, when it is charged, one
`corellia_usage_outbox` row, in the transaction that stops it. The control plane sends
outbox rows every minute, one replica at a time (advisory lock 0x636f7235).

Each row's random id is the identifier the provider tells repeats by. The attempt is recorded
before it is sent. A refusal is known not to have counted, so it is retried for as long as it
takes. No answer means nobody knows, so it is retried only while the provider still recognises
a repeat: 28 days, of Stripe's 30. After that the row is marked unconfirmed for a person to
look up, because charging twice is worse than charging late.

### The provider seam, and Stripe behind it

`BillingProvider` (`console/server/src/billing/provider.ts`) creates a customer, opens a page
for the payment method, opens the portal, reads an account's state, and reports usage. The
Stripe adapter is plain `fetch`:

- Checkout in setup mode collects the card on Stripe's page. No card detail reaches the console.
- A subscription to one metered price invoices each month, closing at 00:00 UTC on the 1st.
- One unit is one micro-dollar owed, markup included, so a new markup needs no new price.
  The adapter reads the price and refuses to sign anyone up, or send usage, on a wrong one.

A webhook must be signed over its exact bytes within five minutes. Even then it is believed
only about which customer to look at: the account is read back from Stripe. Replays, forgeries
of content, and deliveries out of order therefore change nothing. An hourly sweep covers the
ones that never arrive.

### Who may do what

Members see the org's caps, totals, their own spend, and billing status. A collaborator from
outside the org (ADR-054) sees none of it, only what each job they can see has cost. Org admins set caps,
sign up, and accept a markup; they alone see everyone's spend. Factory admins set the markup and
the limit on the operator's key. An org keeps the markup it accepted until it accepts another.

No goal type gains a grant. Caps, markup, and billing are reachable only through these routes,
and an agent in a tree has neither a session nor the billing secrets, which are blanked in the
daemon's and the workers' containers.

## Options considered

- **Metronome instead of Billing Meters.** Stripe's guide now recommends Metronome for new
  usage-based integrations, and marks Billing Meters "Not Recommended" for them while
  describing them as suited to straightforward pay-as-you-go. This is one price, one meter,
  one invoice a month, so a second vendor account would buy nothing. The seam is where that
  would change.
- **Reporting each model call as it happens.** It puts a network call to the billing provider
  on the job's path, or loses usage when a process dies. Settling with the stop does neither.
- **The markup as the price's unit amount.** A new markup would then need a new price and
  every subscription moved. It would also bill in units an org cannot read as dollars.
- **Prepaid credit.** It bounds the bill by construction, but needs refunds and balances. A cap
  bounds the bill too.
- **Stopping running jobs when a cap is lowered.** That throws away work already paid for.

## Consequences

- A cap can hold back jobs although little has been spent, while running jobs hold large
  ceilings. The hold says how much is held.
- Whatever moves a job out of `running` must call `settleSpend`. If one does not, the next stop
  of the same job counts its spend against the caps, but that run is never billed.
- An org that changes how it pays between a claim and the resolving of its key keeps, for that
  one run, the ceiling worked out for the old way.
- Usage is dated when it is reported, so a run that stops just before midnight on the last of
  the month can count against one month's cap and appear on the next month's invoice.
- Usage reported after a subscription has ended is not invoiced. An org that cancels while a job
  runs may not pay for that job.
- Invoices, receipts, taxes, and failed payments are Stripe's to handle.
