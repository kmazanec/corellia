---
type: iteration
title: "28.01 — GitHub App identity: sign-in, orgs, and per-repo authorization for the console"
description: The console's identity slice. App creation by the host's token holder, GitHub sign-in, orgs and repo permissions as dated copies of GitHub's answers, and every route and stream filtered by them.
tags: [identity, auth, github-app, security, tenancy, operator-console, deploy, adr-052]
timestamp: 2026-12-30
status: landed; live proof pending
---

# 28.01 — GitHub App identity

## Source

[github-app-identity-and-grants](../../issues/github-app-identity-and-grants.md),
slices (a), (b), (c), (c2), and (d). Slice (e), per-job tokens for workers, is built
separately.

## What landed

- **`console/server/src/identity/`** — the App (environment or manifest flow),
  sessions, the access directory, installations, webhooks, cookies, and the
  console's public origin.
- **`console/server/src/api/`** — `caller.ts` (who is asking and what they may see)
  and `authorization.ts` (the rules routes apply), with new routes under `/me`,
  `/auth`, `/setup`, `/github`, and `/orgs`. The existing routes and both streams go
  through the same rules.
- **`console/web`** — sign in, sign out, create the App, claim admin, grant access.
- **Deploy** — loopback-only ports, Postgres no longer given all of `.env`, and
  [deploy.md §10](../../deploy.md).

## Decisions

[ADR-052](../../adrs/ADR-052-github-app-identity.md) holds them. The three that shaped
the most code:

- The host's `FRONT_DOOR_TOKEN` is the root of trust. Only its holder can create the
  App, and a sealed cookie carries that proof through GitHub so that the same browser's
  sign-in becomes the factory admin.
- A copy of GitHub's answer is good for 5 minutes for a change and an hour for a read,
  counted from when the check began.
- Webhooks take access away or cause a fresh check, and never add access, which makes
  replays harmless.

## Proof

- Tests run a whole console on a throwaway Postgres schema against an in-memory GitHub
  that enforces PKCE, one-time codes and refresh tokens, and the App's signature. They
  cover a stranger, a member without the repo, a removed member, a suspended
  installation, forged and replayed webhooks, session fixation, a copied database, crafted
  repo names, and a repo name that passed to another account.
- Three protections were removed one at a time to see their test fail: the restart of a
  check when an org changes, the row lock on token refresh, and the org match on jobs.
- The built console was driven in Chromium through creating the App, becoming admin, a
  second person signing in and seeing only their repo's job, and signing out, with GitHub's
  pages faked.

## What remains

- A run against GitHub itself, from a public HTTPS host.
- CI runs the suite without Postgres (`.github/workflows/build-image.yml`), so every
  database-backed test, these included, is skipped there.
