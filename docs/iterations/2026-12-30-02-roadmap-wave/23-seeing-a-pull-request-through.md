---
type: iteration
title: "28.23 — Seeing a pull request through"
description: The factory follows each pull request it opened until it is merged or closed. A failing check, a reviewer's comment, or a conflict with the base branch becomes a revision on the same branch, and how it ended labels every run that built it. Two reviews found 27 problems: 26 are fixed, and one is a recorded tradeoff.
tags: [control-plane, worker, engine, github, pull-request, review, golden, security, console, adr-066, adr-064]
timestamp: 2026-12-30
status: built, live proof pending
---

# 28.23 — Seeing a pull request through

Builds [observe-pr-outcomes](../../issues/observe-pr-outcomes.md) and
[follow-pr-through-review](../../issues/follow-pr-through-review.md). The design is
[ADR-066](../../adrs/ADR-066-seeing-a-pull-request-through.md).

## What landed

- **The record.** Pull requests as a projection of the log (`src/pull-requests/record.ts`), and
  the pure rules that say where one stands and what to do about it (`decide.ts`).
- **The watch** (`console/server/src/pull-requests/`). The control plane looks at each open pull
  request on a webhook and on a poll, records where it stands, and queues at most one revision.
- **The revision.** `revise-pr`, a root that iterates like `deliver-intent` on the pull request's
  own branch, and `update-pr`, the leaf that pushes and answers. Its tool `answer_review` is
  the engine's, like `open_pr`.
- **Conflicts.** The base branch is merged in before the tree opens, so the tree answers for the
  resolution alone, and the first push is a clean merge commit.
- **Outcomes.** Merged, closed, or reverted becomes a golden label on the run that opened the
  pull request and on each that revised it.
- **The console.** A list of pull requests, where each stands and why, its revisions with the
  words that caused them, and buttons to stop, resume, or add dollars.

## Decisions

- **The commission is the admission.** Nobody approves a revision. The first job's ceiling
  covers all of them, ten at most and three without a new word from a person.
- **Only people who can push are heard**, asked of GitHub at each look. The rest is not read.
- **A carried criterion falls away only for a reviewer's comment**, by name, and the engine
  checks it. A failing check never lowers what the work is held to.
- **A merge, not a rebase.** The factory never pushes over commits somebody may have read.

## Two reviews

One read it for what a stranger could do, the other for what it would get wrong. They found 27
problems. 26 are fixed, and the reviewers' failing tests are now in the suites that own the
behavior. One is a tradeoff the ADR records: an answer is posted before the round is judged. The
ones that mattered most:

- A failed revision left the pull request "ready", and the next one excused what it had missed.
- A passing check hid a failing one of the same name, and a fork could supply the passing one.
- One busy pull request could hold up every other org's.
- The repo's own git settings could send a job's token to another host.
- An answer could carry a picture whose address held whatever the model had read.

The same faults were looked for beside where they were found. The words of a new pull request
now go through what an answer does, and no test can reach the real GitHub with git.

## Proof

- `console/server/test/pull-request-life.test.ts` takes one pull request from a commission to a
  revert: the worker opens it, a stranger is ignored, a failing check is mended, a comment
  overrules a criterion, a question is answered, a conflict is merged, and the labels follow the
  merge and the revert.
  Git, the queue, Postgres, the engine, and the HTTP to GitHub are real; GitHub and the model
  are stand-ins.
- `tests/daemon/revise-conflict.test.ts` resolves a conflict over git's own HTTP.
- 4,689 tests pass on the whole branch. The screens were opened in a browser on sample data.

## What remains

- **Live proof.** No pull request has been opened or followed on the real GitHub. What is said
  here of its API rests on its documentation.
- **An App that exists** must be given two permissions and the new events by hand
  ([docs/deploy.md](../../deploy.md)).
- **Dependencies** a pull request's branch adds are not installed for its revision:
  [tree-dependencies-follow-the-branch](../../issues/tree-dependencies-follow-the-branch.md).
- **The single-process daemon** follows nothing, since it has no control plane.
