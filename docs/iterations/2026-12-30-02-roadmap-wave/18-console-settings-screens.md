---
type: iteration
title: "28.18 — Console settings screens: orgs, keys, repos, caps, billing, and the proposal queue"
description: Pages in the web console for what the control plane could already do and only a script could reach. An org's model keys, repos, spend caps, and billing; a repo's own settings; a factory admin's markup and unbilled usage; and the work the factory proposes, to accept, edit, or reject.
tags: [console, orgs, credentials, repo-registry, spend-caps, billing, triage, tenancy, adr-050, adr-054, adr-055, adr-063]
timestamp: 2026-12-30
status: built, live proof pending
---

# 28.18 — Console settings screens

Screens for the APIs of slices [11](11-org-settings-and-repo-registry.md),
[13](13-listener-channels.md), and [17](17-metered-billing-and-caps.md). No new decision:
[ADR-050](../../adrs/ADR-050-operator-console-stack.md),
[ADR-054](../../adrs/ADR-054-repo-registry-and-managed-clones.md),
[ADR-055](../../adrs/ADR-055-listener-channels-and-triage.md), and
[ADR-063](../../adrs/ADR-063-spend-caps-and-metered-billing.md) stand unchanged.

## What landed

- **Orgs** (`/orgs`, `/orgs/{id}`): model keys, billing, spend and caps, and repos.
- **A repo** (`/repos/{owner}/{name}`): branch, ceiling, declared scripts and captures,
  warnings, last error, disable, and read again from GitHub.
- **Proposals** (`/proposals`, `/proposals/{id}`): why each was made, why it is held, what
  it would run, and accepting it with changes or rejecting it with a reason.
- **Factory** (`/factory`): the markup on offer, and usage waiting or unconfirmed. Workers
  stay on the dashboard, whose fleet panel shows them already.
- **The API** gained one field and changed one address. A repo's `registration` names its
  `orgId`. Checkout and the portal send people back to the org's page.

## Decisions

- **The control plane decides; the page only offers.** What is offered comes from the
  caller's role in `/me` and permission in `/repos`. A role the console does not know gives
  nothing: no spend, billing, cap, or key panel is shown or fetched.
- **A refusal is shown in the control plane's own sentence**, beside what caused it.
- **A typed key stays in its field** until the request is made, and is cleared once saved. It
  is not an argument of the mutation, because the query client keeps those.
- **What costs money or stops work says so first**, in a sheet that names the consequence:
  which key the next jobs run on once this one is removed, what a cap leaves for the month.
- **A decision names the version that was read.** If the proposal has changed, the page shows
  each part as it was and as it is, keeps what was typed, and waits to be told to go on.
- **Settings are saved as differences** from what the form was opened with, so one admin does
  not undo what another changed meanwhile in a different setting.
- **Pages of other services** open only from an https address.

## Proof

- `console/web/test`: form to request for repo settings and proposals, what changed between
  versions, amounts and percents, roles, https only, and `keyInUse` against the factory's own
  `modelKeyChoice` for every combination.
- `console/server/test/authorization.test.ts`: `orgId` reaches those who may see the repo and
  nobody else.
- Driven in Chromium at 1440 and 390 pixels against the real API on Postgres, with GitHub,
  the model providers, and Stripe faked, as an org admin, two members, and a factory admin. A
  saved key was in one request body and in no address, storage, or page.
- **The browser found what the unit tests could not.** Rejecting a proposal also accepted it:
  a form component hands its submit handler to every form below it, and the sheet that rejects
  was opened inside the form that accepts. `decide.test.tsx` holds the two apart.
- `billing.test.ts` failed about one run in eight: two checkouts at once could open two
  pages. The cause was in `Billing.beginSetup`, fixed there with a test that fails every time
  without it.

## What remains

- **Live proof** with a real App, provider, and Stripe account in test mode.
- **Unconfirmed usage** is listed, and still settled by SQL ([deploy.md §11](../../deploy.md)).
- **No browser test in the suite.** The walk was a script, not a test CI runs.
