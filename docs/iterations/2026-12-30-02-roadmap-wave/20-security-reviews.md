---
type: iteration
title: "28.20 — Two security reviews, and what they changed"
description: The wave's new surfaces were read by two reviewers looking for ways in, one over the control plane and one over the worker and engine. They found 22 problems, all fixed here. What a person, a repo, and a job are is now decided by ids; a job another worker took stops; a tool's path is judged by where it really leads; and the commit that was checked is the commit that is pushed.
tags: [security, tenancy, control-plane, worker, engine, gates, queue, spend-caps, adr-016, adr-042, adr-051, adr-054, adr-064]
timestamp: 2026-12-30
status: landed
---

# 28.20 — Two security reviews, and what they changed

The wave made one factory serve many orgs, on machines and a log they share, with their
own keys and tokens. Two reviewers read it as an attacker would: one took the control plane
(10 findings), the other the worker and the engine (12). All 22 are fixed, with tests.

## What was wrong, and what holds now

### Who is who

| Was | Now |
|---|---|
| A repo's name decided who could see its jobs and what they ran on. A name can pass to another repo. | GitHub's id decides, with the org. When a name passes on, the old repo's waiting jobs end and say why. |
| Caps and spend followed a login, which can pass to another account. | They follow the account's id. |
| Anybody with access to one of an org's repos counted as its member. | They are a `collaborator`, who sees no spend, billing, caps, or keys. |

### Whose work, and whose money

| Was | Now |
|---|---|
| A worker that lost its job kept building and could still push. | It asks before every model call, tool, check, and token, and winds down on a no. |
| Two workers running one job in turn pushed different work to one branch, and could open two pull requests. | The claim count is part of the branch name, and a job gets one pull request. |
| A job that ran again started with a full ceiling. | The ceiling covers all of a job's runs. |

### What a repo or a model can reach

| Was | Now |
|---|---|
| A tool's path was judged by its spelling, so a link could lead out of the worktree. | One guard judges where the path really leads. `.git` is refused. |
| The secret and process gates read the worktree, and the push sent the branch. | One commit is scanned, pushed, and described in the review map. |
| A repo's git hooks ran during the factory's own git commands. | None runs, and no engine credential reaches what git starts. |
| A git command that failed read as "nothing changed". | It is an error, and the scope gate refuses. |
| An earlier job could leave files in a shared clone's `.git` that changed what the next one read. | Everything there but the clone itself and the factory's notes is removed before each job. |
| Factory settings (`CORELLIA_*` and the like) reached the repo's scripts. | They are left out, as credentials already were. |
| A type that could read the repo could also fetch any URL, and so send it out. | The constitution refuses that pair of grants. |

### What one party can do to everybody

| Was | Now |
|---|---|
| A pattern a model wrote, or a large page or file, could hold up the process. | Patterns run in a thread with a time limit, and scans take time in proportion to the text. |
| A request of any size held the thread that serves everybody. | 1 MB at most, and every list and string has a limit. |
| A database restart ended the console. | A lost connection fails its own query, and is replaced. |
| A noisy signal source filled the log with one proposal's changes. | Ten changes an hour for each proposal, and a repeated refusal is not logged. |
| An error could log a commission's or an answer's text. | The log gets the kind of error and where it happened. |
| A script's background process held a run open past its time limit, and a capture could read an earlier job's server. | The whole process group ends at the limit, and a port that already answers is refused. |

One fix had cut something off, which the merge review caught: with memory read by who wrote
it, a product repo no longer saw the lessons an improvement job files about it. Memory now
belongs to the repo it is about, by the job the improvement answers. The same rule lets an
improvement job read what is already remembered there before it adds to it (ADR-064).

Events that commit late are also shown now: the live view asks again for the ids it passed over.

## What this costs

- **A repo that needs its hooks loses them.** What its hooks check belongs in its declared
  scripts. Changes to files kept in git-lfs cannot be delivered:
  [git-lfs-files-not-delivered](../../issues/git-lfs-files-not-delivered.md).
- **Links are followed only inside the worktree.** Work that has to write through a link into
  `node_modules` is refused.
- **Upgrading a running deployment** reads every user's repo access from GitHub again, and
  drops a cap set on a login nobody has signed in with. A waiting org job whose repo has left
  the registry can no longer be claimed.

## What still holds only by arrangement

- A repo's scripts run as the worker's own user, and can read other clones on its disk:
  [isolate-jobs-on-a-worker](../../issues/isolate-jobs-on-a-worker.md). Until then a worker
  serves the orgs it is told to and no others.
- A script that swaps a path between the check and the use is not stopped, and filters a
  repo's git settings name can still run, without credentials.
