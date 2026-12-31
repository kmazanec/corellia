---
type: issue
title: "B3. DEPLOYMENT to a live URL"
description: The factory's terminal action is open-pr; it has no deploy target, hosting provider, env/secret config, or post-merge release step.
tags: [structural, deploy]
timestamp: 2026-06-25
status: partially-fixed
kind: future-work
severity: medium
---

# B3. DEPLOYMENT to a live URL

## Problem
Corellia's terminal action is `open-pr`. It has no concept of a deploy target,
hosting provider, env/secret config, or a post-merge release step. "Deployed and
reachable" — a hard brief requirement — is outside its model.

## Evidence
Operator did: wrote the Dockerfile + `render.yaml`, created the GitHub repo
(`gh repo create`), pushed, drove the Render dashboard in a browser to create the
blueprint, set `OPENROUTER_API_KEY`, and triggered every redeploy. Source:
the gap-audit iteration (docs/iterations/2026-06-24-01-gap-audit-tiutni/index.md).

## Proposed direction
A `deploy` goal family + provider adapter (start with Render's API:
create-service-from-repo, set env, trigger deploy, poll health), gated behind an
explicit human authority check. Even a minimal "emit the deploy config + a
one-command deploy script + a checklist" artifact would be progress.

## Acceptance hint
A `deploy` goal (behind a human authority gate) takes a merged repo to a reachable
live URL via a provider adapter — or, minimally, emits a deploy config + one-command
script + checklist.

## Resolution

**2026-12-30 — partially-fixed** ([ADR-059](../adrs/ADR-059-first-commit-and-last-mile.md)).
The minimal form of the acceptance hint landed. The new `prepare-deploy` type
writes a provider config, a one-command deploy script, and a checklist for a
target the commission names. It holds file grants only. Its gate
(`src/library/deploy-kit/`) reads the kit and never runs it: the config parses,
`bash -n` accepts the script, nothing in the script can run before the
`--confirm-deploy` guard, it ends on a health check that can fail and says how to
roll back, no file holds a secret value, and the checklist names every
environment variable the app and script read.

**Remains:**

- **A provider adapter that drives a live deploy** (create the service, set its
  environment, trigger the deploy, poll health). It needs a deploy grant, which
  the constitution forbids and the PRD puts out of scope, so it needs a decision
  before it needs code.
- **Creating the remote repository.** A greenfield project has no origin, so
  `open-pr` has nowhere to push until a human creates one.
- **A live proof** that a kit written for a real host deploys when a human runs it.
