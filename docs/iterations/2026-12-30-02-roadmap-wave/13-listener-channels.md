---
type: iteration
title: "28.13 — Work nobody commissioned waits for a person"
description: Findings, merges, failing CI, and labelled issues become proposals; one approval makes one job; a merge proposes a refresh of exactly the repo knowledge it put out of date.
tags: [listener, triage, proposals, merge-channel, signals, webhooks, github-app, knowledge-refresh, control-plane]
timestamp: 2026-12-30
status: fixed pending live proof
---

# 28.13 — Work nobody commissioned waits for a person

Issues: [listener-missing-channels](../../issues/listener-missing-channels.md).
Design: [ADR-055](../../adrs/ADR-055-listener-channels-and-triage.md).

## What landed

- **Triage** (`src/triage/`): pure rules that merge, reject, hold, or, for
  refreshes the operator allowed, accept. The reason is on the log each time.
- **The proposal queue** (`console/server/src/proposals/`): a projection of the
  log. An approval and its job are one transaction.
- **Three kinds of source** (`console/server/src/signals/`): findings of finished
  jobs, merges to the default branch, and GitHub signals (failing CI, labelled
  issues). Webhooks and a ten-minute poll make the same reads as the App.
- **Refresh as a job.** A `map-repo` root with a list of categories runs on a
  worker as `maintenance` work and records one artifact per category.
- **The API:** list, read, accept with edits, and reject, under `/api/proposals`.
- **The App manifest** asks for `issues: read` and three more events.

## Decisions

- Everything waits for a person by default. `CORELLIA_AUTO_REFRESH_REPOS` lets
  named repos refresh their knowledge after an hour without one.
- Outsiders' text goes in one quoted field. Titles leave it out.
- A decision names the revision it was made on.

## What building it found

- Learned artifacts were recorded only when the coverage gate was on, and no
  deployed engine turns it on
  ([knowledge-gate-off-in-deployment](../../issues/knowledge-gate-off-in-deployment.md)).
  A refresh would have learned and kept nothing. Recording is now separate from
  the gate, which is still off.
- An artifact was filed under whatever repo path the model wrote. The engine now
  stamps the real one.
- Text in a spec that looked like `// from docs/issues/<slug>.md` would have tied
  a run to that issue. Signal commissions name their provenance explicitly.
- An issue form can apply a label for anyone, so a label proves nothing about who
  asked.

## Proof

Hermetic tests against a fake GitHub that checks tokens, repos, and permissions,
and a real Postgres. They cover forged and replayed deliveries, a hostile issue
followed into the prompt a model would receive, simultaneous accepts, a stranger
on every route, a merge that touches nothing mapped, and webhook and poll racing.
A refresh runs through the real engine and worker loop with a scripted model.

## What remains

- A live run: a real finding approved into a root, and a real merge refreshing
  exactly what it touched.
- The web screen for the queue.
- CI that reports commit statuses instead of checks, and signals from anywhere but
  GitHub.
- The single-process daemon has no proposal queue.
- Ranking the backlog into the same queue is
  [groom-backlog-into-proposals](../../issues/groom-backlog-into-proposals.md);
  timed work is [maintenance-schedule](../../issues/maintenance-schedule.md).
