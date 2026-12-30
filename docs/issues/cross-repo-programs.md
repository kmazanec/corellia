---
type: issue
title: Run programs that span repositories
description: A commission runs in one repo, so an API change and its client need two commissions and a person to order them.
tags: [engine, structural, multi-repo, contracts, pull-request]
timestamp: 2026-12-30
status: open
kind: idea
severity: low
---

# Run programs that span repositories

## Problem

A tree has one worktree and one PR. Work that changes a service and its callers
needs a person to split it, freeze the interface, and merge in order.

## Shape

- A program is a root whose children are commissions in different repos.
- The shared contract freezes first, as it does within a tree, and each repo's
  tree is given it as a fixed input.
- Each repo gets its own PR, credentials, and ceiling. The program states the
  merge order and waits on `merge-observed`.
- Triage and access are checked per repo. Reaching one repo grants nothing in
  another.

## Depends on

[repo-selection-and-on-demand-workers](repo-selection-and-on-demand-workers.md)
and [observe-pr-outcomes](observe-pr-outcomes.md).

## Acceptance hint

One commission changes an endpoint in one fixture repo and its client in
another, with two PRs that name each other and the order to merge them.
