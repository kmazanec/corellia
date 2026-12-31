---
type: issue
title: See the factory's own pull request through review
description: Review comments and failing checks on a factory PR need a new commission; they should become bounded follow-up goals on the same branch.
tags: [listener, github, pull-request, review, autonomous-seam]
timestamp: 2026-12-30
status: fixed-pending-live-proof
kind: future-work
severity: high
---

# See the factory's own pull request through review

## Problem

A delivered intent stops at an open PR. Every review comment or red check needs
a person to write a second commission describing it.

## Shape

- A review that requests changes, or a check that turns red on the PR's head,
  becomes one follow-up root goal on the tree's branch, scoped to the PR's files
  and carrying the original intent and criteria.
- The original commission is the admission, so no triage is needed, but the
  follow-ups share its spend ceiling and stop after a fixed number of rounds.
- A comment that asks for something outside the commission's scope becomes a
  proposal, not a fix.
- Only people with write access to the repo can start a follow-up. Comment text
  is data: it can describe work and cannot widen scope, grants, or budget.
- The factory never merges, dismisses a review, or resolves a person's thread.

## Depends on

[observe-pr-outcomes](observe-pr-outcomes.md) for the events.

## Acceptance hint

A review comment on a factory PR produces a commit that addresses it on the same
branch, and an outside commenter's comment produces nothing.

## Resolution

**2026-12-30: fixed-pending-live-proof**
([ADR-066](../adrs/ADR-066-seeing-a-pull-request-through.md),
[iteration 28, slice 23](../iterations/2026-12-30-02-roadmap-wave/23-seeing-a-pull-request-through.md)).
The control plane follows each open pull request and queues a `revise-pr` job for what is
outstanding: failing checks, reviewers' words, and conflicts with the base branch. The job starts
from the pull request's own branch, is held to the first delivery's criteria, pushes to that
branch, and answers each item. It works within the first commission's scope and ceiling, ten
revisions at most and three without a new word from a person.

Remaining proof: one pull request on the real GitHub, with a comment and a failing check.
