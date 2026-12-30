---
type: adr
title: "ADR-053: a job's credentials arrive with its claim, scoped to its repo and its org"
description: A worker serves many owners, so what a job may spend and push to cannot come from the worker's environment. A decorator over WorkerLink resolves each claimed job's GitHub token (minted for its one repo) and model keys (the org's own, else the house key if allowed, else none) and hands them over with the claim; the worker binds a per-job brain and sandbox to its one long-lived engine. A missing name is an error, never a fallthrough to the process environment, and a job stopped by its credentials ends blocked with a reason an operator can act on.
tags: [adr, architecture, credentials, security, tenancy, worker, brain, github-app, provider, orgs]
timestamp: 2026-12-30
---

# ADR-053: a job's credentials arrive with its claim

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (`src/contract/credentials.ts`; `JobOutcome` gains `blocked`; `JobRecord` gains `keySource` and `keyId`)
**Relates to:** ADR-012 (secrets through the environment), ADR-018 (provider
failure layers), ADR-025 (the PR boundary), ADR-044 (the model catalog), ADR-051
(workers and `WorkerLink`)

## Context

A worker used one `OPENROUTER_API_KEY` and one `GITHUB_TOKEN` for every job it
claimed. That is right while one operator owns every repo. Once other orgs
install the factory's GitHub App, it would spend the operator's money on their
work and push to their repos with a token that reaches everyone's.

## Decision

**Credentials come with the claim.** `CredentialedLink` wraps any `WorkerLink`.
On a claim it asks a `CredentialProvider` for the job's credentials, records
whose key it is on the job, and returns them on `ClaimedJob.credentials`. The queue
never handles a secret, and an HTTP link (ADR-051 Phase 3) can be wrapped the
same way.

**The job says which key it ran on.** Beside `key_source` it holds `key_id`, the id of
the org's stored key: never the key, sealed or not. An org with both keys has the
OpenRouter one recorded, since every job needs it. The next claim replaces both columns.
The id gets a new value whenever a key is replaced, so it never names a key the job did
not run on. The console turns it into the label and last four characters an admin saved
the key under, on a route of its own (`GET /api/jobs/{jobId}/model-key`), because a job
is shown to everyone who may read its repo and an org's keys only to its admins. A key
replaced or removed since reads as exactly that.

**Which model key.** `PgCredentialProvider` decides, in this order:

1. The org has a stored key: the org's.
2. It has none, and a factory admin set `house_key_allowed`: the host's.
3. Otherwise the job may not run.

An org with a key of its own is never moved to the house key, whether its key
cannot be opened, is for the wrong provider, or is refused mid-run. Every job
needs an OpenRouter key; an Anthropic key adds the direct route.

**Which GitHub token.** An installation token for the job's repo and no other,
reused until five minutes before it expires. A token request names a repo without
its owner, so the provider first checks that the owner is the org's login. The
App key comes from `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` when they are
set, else from the stored App: the real environment wins, as in ADR-012.

**A job with no org** runs on the worker's environment, as a single operator's
queue always has.

**One engine, bound to one job at a time.** The engine, stores, and pattern store
live as long as the worker. `Engine.bindJob` gives the next tree a brain built on
the job's keys and a sandbox naming the job's checkout, repo, and token source;
the release after the run drops them. `JobEngine.bind(claimed, workspace, hold)` is
where a job's repo root enters, and the worker's hold on the job, which stops the
run when the queue gives the job to another worker (ADR-051).

**No fallthrough.** The brain reads keys only from the map it was built with: the
factory's model settings plus the job's keys. A catalog model that names a key
the map lacks is an error. Once its stores are open, the worker also removes its
secrets from `process.env`, so a child process cannot inherit one whatever code
starts it, and engine code cannot reach a key it was not handed.

**The PR tools ask for a token at each use.** `GitTokenSource` answers with the
job's token, a fresh one near expiry, or a refusal. Once GitHub says the repo is
no longer granted, nothing more is pushed. Nor is there a token for a job this
worker has lost: each one is given out only after the queue has said the job is
still this worker's, and `push_branch` asks again right before it pushes. A job's
push goes to its repo over HTTPS whatever the checkout's remote says, with the
checkout's hooks and credential helpers off. The daemon and jobs without an org
keep the operator's `GITHUB_TOKEN`.

**A credential fault ends the job `blocked`.** An operator has to act, so it is
not a failure of the work. Before the run, the reason goes on the job. During it,
an org key its provider calls invalid, out of credit, or not allowed is not sent
again; the tree winds down and is preserved, and the job is blocked with a reason
naming the org's key. No `blocker-routed` event is written, because the factory
has nothing to learn from it. A run that ends clean stands even if a key was
refused on the way: it passed its gates. The house key failing stays an ordinary
provider failure (ADR-018), and the job `failed`.

## Tradeoffs

- **A long outage also blocks.** If GitHub or the database is unreachable at claim,
  the job is put off and tried again, with longer pauses, for about two hours
  (ADR-064). After that it is blocked and has to be commissioned again.
- **One key fault stops all calls on that key**, even if it was about one model.
- **An org job on a custom catalog** fails if the catalog picks a model whose key
  only the host has.

## What this does not protect against

A worker runs a target repo's own code as its own user. Outside the factory's
image, that code can read the worker's original environment through `/proc`; the
image closes that (ADR-064). Anywhere, it can read other files the user can read,
including the askpass helper while a push is under way. A job's shell can also
edit the checkout's git config, which could redirect a push and its token; that
token reaches one repo and dies within the hour. Serving orgs whose code the
operator would not run on the host needs each job under its own user or
container. Nothing here provides that.

`WEB_SEARCH_URL` is still inherited by child processes and shared by all jobs, so
a key written into it is not protected.

## Consequences

- Code that runs in a worker must take a key from the job's credentials or the
  captured host environment. Reading `process.env` for one finds nothing.
- Every worker and the control plane need the same `CORELLIA_SECRET_KEY`.
- Tokens are cached in worker memory until they expire. Model keys are read for
  each claim, so replacing one takes effect at the next job.
