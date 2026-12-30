---
type: iteration
title: "28.22 — The key a job ran on, and removing a repo"
description: Two issues finished up to their live proof. A job records which of its org's stored model keys it ran on, and the console names that key to the org's admins only. An admin can remove a repo, which ends its waiting jobs and has every worker delete its clones, without a failed read, an old removal, or a link ever deleting anything else.
tags: [console, control-plane, worker, credentials, repo-registry, workspace, tenancy, security, adr-053, adr-054, adr-064]
timestamp: 2026-12-30
status: built, live proof pending
---

# 28.22 — The key a job ran on, and removing a repo

Finishes [org-model-api-keys](../../issues/org-model-api-keys.md) and
[repo-selection-and-on-demand-workers](../../issues/repo-selection-and-on-demand-workers.md).
The decisions are in [ADR-053](../../adrs/ADR-053-per-job-credentials.md),
[ADR-054](../../adrs/ADR-054-repo-registry-and-managed-clones.md), and
[ADR-064](../../adrs/ADR-064-repo-agnostic-workers.md).

## What landed

- **The key on the job.** `JobRecord.keyId` and `corellia_jobs.key_id`, written with `key_source`
  at the claim. `GET /api/jobs/{jobId}/model-key` answers an admin of the job's org with the
  key's provider, label, and last four characters. The job's page shows it to them.
- **Removing a repo.** `DELETE /api/repos/{owner}/{name}` and **Remove** on the repo's page.
  The rules are in `src/substrate/pg-repo-removal.ts`, in one transaction under the claim lock.
- **The purge.** Between jobs, at most once a minute, a managed worker asks which of the repos
  it holds clones of have been removed, and deletes those clones (`src/workspace/purge.ts`).

## Decisions

- **The key is not part of the job.** A job is shown, and streamed, to everyone who may read its
  repo. A field there that some readers must not see would have to be remembered in every view.
- **Removal is refused while a job runs**, and ends the jobs that wait. A job whose worker went
  silent counts as waiting, or a dead worker could block the removal for good.
- **The worker needs a positive record to delete.** "Not in the registry" is also what a failed
  or empty read looks like.
- **The count of removals is part of a clone's path**, so an old removal and a new clone are told
  apart by name. Dates would have compared the clocks of two hosts.
- **An operator's job on a registered repo** now uses the clone directory with the repo's id, as
  an org's does, so a removal finds it.
- **The JSONL log's path was left as it is.** Only the single-repo daemon uses it; the issue says
  why that is no fault.

## Proof

- The shared job-queue contract holds both queues to recording the key. No secret is on the job
  a worker is handed or the one stored, and neither the key nor its id is in any answer the
  console gives about the job.
- `console/server/test`: the key is refused to a repo admin who is only a member of the org, to a
  `collaborator`, and to a stranger; the removal to someone who can only push, to an admin of
  another org, to one whose right GitHub has taken back, and to a request from another site.
- `tests/substrate/pg-repo-removal.test.ts`: other orgs' and other repos' jobs, a silent worker's
  job, the envelope, and enabling again.
- `tests/workspace/purge.test.ts`, with real git repos: a clone in use, one with a worktree, a link
  at every level, a file the workspace did not make, an empty or failed read, and a clone made
  after the removal. Taking out any one of four guards fails exactly one test.
- A real worker process deleted the clones of a removed repo and kept its new ones and
  another repo's.
- Driven in Chromium against the real API on Postgres, with GitHub and the providers faked: the
  key's label for an org admin and nothing for a member, and a removal refused, then done.

## What remains

- **Live proof**, as each issue names it.
- **A `removed` status** in the log. A removal is announced as `disabled`, and
  `corellia_repo_removals` says who removed the repo and when.
