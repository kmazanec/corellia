---
type: issue
title: Deliver changes to files kept in git-lfs
description: A worker sees a git-lfs file as its pointer, and where git-lfs is installed a push leaves the new contents behind, so work that changes such a file cannot be delivered.
tags: [workspace, delivery, git, worker, adr-016]
timestamp: 2026-12-30
status: open
kind: bug
severity: low
---

# Deliver changes to files kept in git-lfs

## Problem

git-lfs keeps large files outside the repo and leaves a small pointer in their
place. It relies on two programs git starts for it: a filter, which swaps contents
and pointer, and a `pre-push` hook, which uploads the contents.

- The worker image has no git-lfs, so a job reads the pointer where it expects the
  file, and an edit replaces the pointer with plain contents.
- Where a host does have it, the filter runs and the hook does not: the factory's
  git commands run no hooks (ADR-016). The push carries a pointer to contents
  nobody uploaded.

Work that touches no such file is not affected.

## Evidence

- Found by reading `src/library/repo-git.ts` and the `Dockerfile` during the
  security review ([28.20](../iterations/2026-12-30-02-roadmap-wave/20-security-reviews.md)).
  No run has met it yet.

## Shape

- Say so first: a job whose change set includes a path with `filter=lfs` in
  `.gitattributes` is refused with that reason, before anything is pushed.
- Then support it: git-lfs in the worker image, and `push_branch` running
  `git lfs push` for the one commit it checked, with the job's token.

## Acceptance hint

A job that changes a file under a git-lfs pattern either delivers a branch whose
contents a fresh clone with git-lfs can read, or ends with a sentence that names
the file and git-lfs. It never pushes a pointer to contents that are not uploaded.
