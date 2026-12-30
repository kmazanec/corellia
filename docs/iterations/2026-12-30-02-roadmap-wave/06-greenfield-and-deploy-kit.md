---
type: iteration
title: "28.06 — Greenfield bootstrap and the deploy kit"
description: Both ends of a delivery — an opt-in first commit and scaffold for an empty directory, and a deploy kit that a human runs.
tags: [greenfield, scaffold, bootstrap, deploy, goal-types, front-door]
timestamp: 2026-12-30
status: complete
---

# 28.06 — Greenfield bootstrap and the deploy kit

Design: [ADR-059](../../adrs/ADR-059-first-commit-and-last-mile.md). Issues:
[greenfield-bootstrap](../../issues/greenfield-bootstrap.md),
[deployment-to-live-url](../../issues/deployment-to-live-url.md).

## What landed

- **First commit** (`src/engine/repo-bootstrap.ts`, `src/listener/greenfield.ts`):
  `greenfield: true` on a commission gives an empty directory one fixed commit.
  `commission:run` supports it.
- **`scaffold-project`** (build family): spec, gate, and skill section. The gate
  runs the project's own install, typecheck, and tests.
- **Scaffold-first split gate** (`src/engine/decision/scaffold-first.ts`), active
  only at the root of a tree that forks from the bootstrap commit.
- **`prepare-deploy`** (deliver family) and its gate (`src/library/deploy-kit/`).
  File grants only.

## Decisions made while building

- **No prescriptions on checks that read the worktree.** A prescription routes to
  the repair rung, whose output is an artifact that nothing writes to disk, so the
  recheck would read the same files and fail again. These checks put the fix in
  the finding and rely on a second ladder rung.
- **The script guard is proven from text.** Running a script to see whether it
  refuses is the one test that can deploy by accident.

## Found on the way

- **A ladder that repeats a tier could loop without end.** The integration test
  ran until its timeout: the rung was looked up by tier name, so `[high, high]`
  always resolved to its first rung. The repeated-failure guard missed it because
  test output carries timings, so no two findings matched. `improve-factory`
  declares the same ladder. Fixed in `src/engine/attempt/state.ts`, with
  regression tests.
- **Opening a tree in a plain directory left a `.git/info/exclude` behind** before
  failing. `openTreeWorktree` now checks for a commit first.

## Proof

`tests/integration/greenfield.test.ts`, with the real listener, engine, library,
and gates, a scripted brain, and no network. An empty directory ends as a branch
with a green project and a deploy kit; the test plays the human and merges it; a
second, ordinary commission forks from the merge and builds on the contract. The
first split omits the scaffold and the first scaffold attempt omits its test, so
both gates are seen to reject and recover. Unit suites cover each refusal and each
rule of the kit, and that neither findings nor child processes carry a secret.

## What remains

- A live greenfield run with real package installs, then a live increment on it.
- A live deploy by a human from a kit written for a real host.
- A provider adapter, which needs a deploy grant the constitution forbids today.
- Creating the remote repository for a new project.
