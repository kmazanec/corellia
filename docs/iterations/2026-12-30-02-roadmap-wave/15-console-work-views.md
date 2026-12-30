---
type: iteration
title: "28.15 — Console work views: what a job produced, how goal types do, why a job waits, and a fuller commission form"
description: The console slice of the roadmap wave that is about looking at and starting work — an artifact page built from the event log, goal-type stats limited to the jobs a reader may see, plain words for why a job is queued, and a form that takes everything the commission contract does.
tags: [console, artifacts, stats, queue, commission, untrusted-input, adr-050, adr-051]
timestamp: 2026-12-30
status: built, live proof pending
---

# 28.15 — Console work views

Covers the looking-at and starting-work parts of
[operator-console-ui](../../issues/operator-console-ui.md). The decisions of
[ADR-050](../../adrs/ADR-050-operator-console-stack.md) and
[ADR-051](../../adrs/ADR-051-control-plane-worker-split.md) stand unchanged.

## What landed

- **Artifacts.** `GET /jobs/{id}/artifacts` is a fold over the job's events
  (`console/server/src/read-model/artifacts/`). `…/artifacts/body` serves one file
  or text at a time. The page is `/jobs/{id}/artifacts`.
- **Goal-type stats.** `src/eventlog/goal-runs.ts` turns a log into one record per
  goal and rolls them up by type. `GET /stats/goal-types?window=` serves it, and
  the page is `/stats`.
- **Waiting.** The console asks the queue's own claim rules why each queued job is
  held (`PgWorkerLink.holds`) and puts the reason in words, with who can act
  (`console/server/src/read-model/job-wait.ts`). The parked notice shows the
  question's deadline and what happens after it.
- **Commissioning.** The form and the API take `external` and `greenfield`. The API
  checks `external` with the factory's `externalNeedsProblem`.

## Decisions

- **A job's output is untrusted.** Every part is checked below the depth the log's
  parser checks, and a part that does not fit reads as absent. Lines, lists, and
  bodies are capped on the wire and say what was left out. Text is shown as text.
  Only an https URL with no user name in it becomes a link.
- **Bodies are fetched when opened**, 256 KiB at most, so the page stays small.
- **Stats are counted per reader.** They are summed on request over the jobs that
  reader may see. A goal type only hidden jobs used does not appear.
- **A hold's own detail is not shown.** It can name another job or an operator's
  budget, so the console words the reason itself.
- **First try** means delivered in one attempt, with no failing verdict and no
  question asked, out of the goals that have ended.
- **The repo picker only spares a refusal.** The control plane still decides.

## Proof

- `console/server/test/authorization.test.ts`: a job a person may not see answers
  404 on both artifact routes, exactly as a missing one does. One goal's body
  cannot be read through another job. Each person's stats count their own jobs.
- `console/server/test/job-artifacts.test.ts`: malformed parts, markup, and a log
  of oversized values.
- `console/server/test/commission-request.test.ts`: 23 shapes of `external`, each
  taken or refused by the API as the factory's own rule says.
- `console/server/test/job-wait.test.ts`: the reasons, on the in-memory queue and on
  Postgres, never naming the job in the way.
- Driven in a browser at 1360 and 390 pixels, with a worker on the simulated
  engine: commissioned from the form, watched on the artifacts page without a
  reload, parked, answered, resumed.

## What remains

- **Live proof** against a run with a real model.
- **Event streams are not capped.** `/jobs/{id}/events` and the live stream send
  each event whole, artifact bodies included.
- **No patch.** The log holds each file's content and its line counts, so the page
  shows those and not a diff.
- **NUL bytes.** A goal that emits a binary file writes an event Postgres refuses to
  store, because `jsonb` cannot hold `\u0000`. A saved local run has one.
