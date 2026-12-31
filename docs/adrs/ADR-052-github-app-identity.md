---
type: adr
title: "ADR-052: GitHub is the console's identity provider and its authorization, held as short-lived verified copies"
description: The console knew one operator, whoever held FRONT_DOOR_TOKEN. Each factory now gets its own GitHub App, created from the console by the holder of that token. People sign in with GitHub, and what they may see or do is what GitHub says they may read or push to, copied into Postgres with the time it was confirmed. A change needs a confirmation under five minutes old and a read one under an hour; past that the copy grants nothing. Webhooks only take trust away or cause a fresh check. Jobs belong to the GitHub account that installed the App, and a caller is never told a hidden thing exists.
tags: [adr, identity, auth, authorization, github, github-app, security, tenancy, operator-console, control-plane]
timestamp: 2026-12-30
---

# ADR-052: GitHub is the identity provider and the authorization

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** no
**Relates to:** ADR-012 (secrets stay out of events and children), ADR-026 (front
door and its bearer token), ADR-045 (deploy path), ADR-050 (console stack),
ADR-051 (control plane and workers), issue
[github-app-identity-and-grants](../issues/github-app-identity-and-grants.md)

## Context

The console accepted one secret, and its holder could do everything. That does
not let a second person in, does not let an outside account offer its repos, and
cannot say who asked for a job. GitHub already answers all three: who a person
is, which repos they may read or push to, and which repos an account has opened
to an App. Any list of permissions kept inside the factory would be a second copy
that drifts from the first.

The questions this decision settles are who may create the App on a fresh public
address, how long a copy of GitHub's answer can be trusted, and what an attacker
gains from each piece they might hold.

## Decision

### The host's token is the root of trust

- Creating the App needs `FRONT_DOOR_TOKEN`. A visitor who finds a new console
  first can do nothing with it.
- GitHub's manifest flow leaves the console and comes back, and the return trip
  cannot carry the token. A sealed, httpOnly cookie set when the flow began stands
  in for it, and must match the `state` GitHub returns.
- **The first admin.** Finishing App creation gives that browser a sealed claim
  cookie, good for 15 minutes. The next GitHub sign-in from it makes that account a
  **factory admin** and clears the cookie. The token holder can also ask for a
  claim later, which covers an App provisioned through `GITHUB_APP_*`, an
  interrupted first run, and a second admin. The claim gives its holder nothing the
  token did not.
- The token keeps working for scripts and acts as a factory admin. With no App
  configured it is the only way in, as before.
- A deployment has one App. A second creation is refused, even one already under
  way.
- An App without `CORELLIA_SECRET_KEY`, or with a key that does not open it, stops
  the control plane from starting. It never falls back to a weaker mode silently.

### Sessions

- Sign-in uses GitHub's web flow with `state`, PKCE (S256), and expiring tokens.
- The browser holds a random 256-bit id. The database holds its hash, and the
  GitHub tokens sealed and bound to that session's row, so a stolen dump contains
  no usable session or token and a sealed value moved to another row does not open.
- Each sign-in makes a new id and ends the browser's previous session. Sessions
  last at most 30 days.
- Cookies are httpOnly, `SameSite=Lax`, and on HTTPS `Secure` with the `__Host-`
  prefix. A cookie-carried change must also come with an `Origin` equal to the
  console's own.
- GitHub's refresh tokens work once, so refreshing takes a row lock and replicas
  cannot spend each other's. If GitHub refuses a refresh, the session ends. If
  GitHub cannot be reached, the session stays and grants nothing past its window.

### Authorization is a dated copy of GitHub's answer

One sweep, made with the user's own token, reads the installations they can reach,
their role in each, and their permission on each repo. It replaces what was stored
and is stamped with the time it **began**.

| Use | Oldest acceptable stamp | Otherwise |
|---|---|---|
| Change (commission, answer, cancel) | 5 minutes | ask GitHub first; refuse if it cannot answer |
| Read, list, stream | 1 hour | the same; over 5 minutes old also starts a check in the background |

- Reading a repo shows its jobs. Pushing to it (`write` or more) allows
  commissioning, answering, and cancelling. An org's admins are GitHub's owners of
  it. The factory grants nothing itself, apart from factory admin.
- Open streams check their caller again every few seconds against the same rules.
  They drop what is no longer visible, and close when the session or the check
  fails.
- **Orgs are GitHub accounts, keyed by GitHub's id.** A user sees a job when they
  can read its repo **and** the installation covering that repo belongs to the org
  the job was run for. The second condition matters because an account name can be
  given up and registered by someone else, and the id cannot.
- Jobs with no org are the operator's and only factory admins see them. This is
  every job from before the App, and every job on a repo no installation covers.
- An org whose installation is suspended or removed grants nothing.

### Never confirm that a hidden thing exists

Something the caller may not see answers 404, word for word as a missing thing
does. 403 is kept for what they can see and may not change. The same view filters
lists, counts, streams, and the fleet: a worker busy with a hidden job looks idle,
and the log's cursor and the health route's count are withheld. Users cannot choose
job ids, since ids are shared by every org and a refused one would reveal a job.

### Webhooks remove trust and never add it

A delivery must carry a valid signature over its raw bytes. A genuine one then only
expires stored copies, or causes the installation to be read again from GitHub, so
a delivery repeated or replayed later finds the present state and changes nothing.
GitHub does not sign the delivery id, so remembering ids would prove little. The
payload itself is believed in one case, a loss of access while GitHub cannot be
asked. A sweep that was already reading when a webhook arrived starts over instead
of restoring what the webhook removed.

Webhooks are optional. Installations are also read when a user is checked and
every ten minutes. GitHub's return from the install page carries an installation id
that anyone can put in a link, so it is ignored.

### The console's address

`CORELLIA_PUBLIC_URL` fixes the origin used for redirects, cookies, and the
cross-site check. Without it, `X-Forwarded-*` is believed only from a loopback
peer. The deploy stack publishes ports on loopback and expects the host's own
proxy to provide TLS.

## Tradeoffs

- **Up to an hour of stale reads** when webhooks do not arrive, in exchange for
  pages that do not wait on GitHub. In practice the background check cuts this to
  one page view after five minutes. Changes never get the longer window.
- **GitHub down means no commissioning by users** after five minutes. The operator
  token still works.
- **The claim cookie is not strictly single-use.** It is cleared on use, but a copy
  taken from the browser would work until its 15 minutes end. That needs the
  browser of someone who already holds the token.
- **Event numbers are global**, so gaps in one org's sequence hint at how busy the
  whole factory is. They reveal no names.
- **A renamed repo loses its old jobs** from its readers' view when it is not in the
  registry, because jobs record the name. A registered one keeps them: its jobs are
  renamed with it (ADR-054).

## Consequences

- Routes state their rule through helpers in `console/server/src/api/authorization.ts`
  (`requireRepoPermission`, `requireOrgAdmin`, `requireFactoryAdmin`, and others),
  and every route not explicitly opened refuses anonymous callers.
- The App is public, so any account can install it. That alone spends nothing: a
  commission needs a repo its org has enabled and a model key the org may use, and a
  new org may not use the operator's ([ADR-054](ADR-054-repo-registry-and-managed-clones.md)).
- Postgres no longer receives the whole `.env`, since it would then hold the key to
  the secrets it stores.
- Jobs carry `orgId` and `commissionedBy`, which the per-job credentials and org
  model keys build on.
