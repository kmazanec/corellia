---
type: issue
title: Give a tree the dependencies its own branch declares
description: A tree's scripts run on what is installed for the default branch, so work on a branch that adds or updates a dependency cannot be checked where it is written.
tags: [workspace, worktree, dependencies, worker, pull-request, adr-016, adr-064, adr-066]
timestamp: 2026-12-30
status: open
kind: bug
severity: medium
---

# Give a tree the dependencies its own branch declares

## Problem

A tree's worktree links to the `node_modules` or `.venv` of its clone
(`linkInstalledDependencies` in `src/engine/worktree.ts`), and a managed clone installs
what the default branch's manifest and lockfile name (`src/workspace/dependencies.ts`).

- A revision starts from its pull request's branch (ADR-066). Where that branch adds or
  updates a dependency, a script that needs it fails in the tree and passes in CI, or the
  other way round. The scripts that hold the revision are then no guide to the checks it
  is there to mend.
- A first delivery that has to add a dependency cannot install it either: `run_command`
  refuses `npm install`, since the shell may not reach the network.

## Evidence

- Found by reading both files while building ADR-066. No run has met it yet.

## Shape

- When a tree starts from a commit whose install inputs differ from the clone's, the worker
  installs into the tree's own directory before the tree opens, as it does for the clone:
  no secrets in the environment, and a time limit.
- An engine-side tool installs again when a leaf has changed the manifest, so that adding a
  dependency is a brokered act that the log records. It takes no package names beyond what
  the manifest says.
- `runScriptAtBase` compares two commits, and each needs its own install where they differ.

## Acceptance hint

A revision of a pull request that adds a dependency runs the repo's tests with that
dependency installed, and the clone's own install is as it was.
