---
type: adr
title: "ADR-064: a worker can serve any registered repo, in a clone it keeps per job"
description: A worker was tied to one mounted checkout. A managed worker has none. For each job it takes a clone of that job's repo from a workspace root, made or fetched with the job's own token and locked for as long as the job runs, and it narrows every store it shares between jobs to that job's repo. Something being down puts a job off instead of blocking it. A repo's scripts still run as the worker's user, so whose repos share a worker is the operator's to say, and what stays exposed is listed.
tags: [adr, architecture, worker, control-plane, repo-selection, git, workspace, security, tenancy, memory]
timestamp: 2026-12-30
---

# ADR-064: a worker can serve any registered repo

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (`src/contract/jobs.ts`: `WorkerLink.defer`, `JobResume`, the `deferred` hold; all additions)
**Relates to:** ADR-016 (a worktree per tree), ADR-026 (preserve, don't await),
ADR-049 (shared memory), ADR-051 (workers and `WorkerLink`), ADR-053 (per-job
credentials), ADR-054 (the repo registry), ADR-056 (claim rules)

## Context

A worker built in one checkout, mounted when the host was set up. Working on
another repo meant logging in, cloning it, and redeploying. The registry
(ADR-054) lets an org say which repos the factory works on, and ADR-053 gives
each job a token for its own repo. What was missing is a worker that needs
nothing prepared for it.

Once one worker serves many owners, everything it keeps between jobs can carry
one owner's data to the next, and a repo's scripts sit beside other repos' code.

## Decision

**Two kinds of worker.** With `CORELLIA_REPO_ROOT` (or neither setting) a worker
is pinned to one checkout, as before. With `CORELLIA_WORKSPACE_ROOT` it is
managed: it serves registered repos from clones of its own. Setting both is an
error, and so is a pinned worker told to serve `*`, which would build every
repo's jobs in one checkout.

**A clone per job, not per repo.** Clones are at
`<root>/repos/<owner>/<name>@<id>/<n>`, where `<id>` is GitHub's for the repo, so
another repo that takes over the name gets clones of its own. A renamed repo gets new
ones too, so a job parked before the rename starts again from the default branch, and the
clone with its worktree is kept. A job takes the first free one and holds it to
the end; two jobs on one repo get one each. Sharing one would let a job move
HEAD or reinstall dependencies under another. The lock is `flock`, held by a
helper process that dies with the worker, so a killed worker leaves nothing to
clean up. A slug must be a plain `owner/name` before it becomes a path. For a repo that was
removed and enabled again, `-<removals>` follows the id.

**Never mistaken for whole.** A clone is built under another name and renamed
into place. One that turns out damaged is replaced, or set aside when it holds
worktrees. One whose origin is another repo is refused, not reused.

**The default branch as GitHub has it now.** Every job fetches the registered
default branch and starts from it. The clone has no local branch of that name, so
nothing can be committed to it there. `push_branch` refuses it, and PRs go to it.

**The token stays out of reach of disk and `ps`.** It goes to git through
`GIT_ASKPASS`, as for a push. An earlier job's scripts could have left files in
`.git` that make git call another host, run a program, or take other objects. So
before the token is used, everything there goes except a short list
(`src/workspace/git-dir.ts`): the objects, refs, reflogs, index, and worktrees of
the clone, and the factory's own `corellia-*` notes. The config is written afresh.
Clones are always full, so none needs `shallow` or another object store.

**Dependencies are installed in the clone**, because a worktree links to its
clone's. `npm ci`, or `npm install` without a lockfile, runs when what decides the
result has changed, with the environment every repo script gets.

**Room is made only from what nobody would miss.** Before a new clone, the least
recently used go until the clone limit and the free-disk reserve both hold. A
clone in use, with a worktree, or with a commit GitHub lacks is never evicted. If
that leaves no room, the job waits.

**The clones of a removed repo go, whatever they hold** (`src/workspace/purge.ts`). When an
admin removes a repo (ADR-054), each worker deletes the clones it has of it. It looks between
jobs, at most once a minute. Unlike eviction this takes worktrees and unpushed commits too: the
admin asked, and was told. What could make it delete the wrong thing is closed off:

- **Only a record deletes.** A repo missing from what was read, or a read that failed, says
  nothing. The worker asks for the removals of the ids it holds, and acts on what is there.
- **An old removal cannot reach a new clone.** The record counts removals, and a clone's
  directory says how many there had been when it was made. Only a lower count is deleted.
- **A clone in use is left** for a later pass, by the same lock a job holds.
- **Only the workspace's own names, where they say they are.** The directory must resolve to
  its place in the workspace root. A link is neither followed nor deleted, and neither is
  anything the workspace did not make.

**The shared log is narrowed for each job** (`src/daemon/job-runs.ts`):

| Store | Narrowed to |
|---|---|
| Event log, and the knowledge and facts read from it | the org's jobs on the repo |
| Project memory | what those jobs wrote, what an improvement job that answers one of them wrote about the repo, and what an operator settled about the repo by name |

The repo is GitHub's id (ADR-054), so neither row reaches another org's work on a repo
that changed owner, or another repo's that had the name. A memory an operator settled is
known only by name. Once two repos' jobs have written under one name, such a memory could
hold either's words, and neither reads it. An improvement job writes about two repos, its
own and the one whose run it answers, so it reads the project memory of both, and nothing
else of the second.

`type` and `global` memory is read by every job. Only the factory's own
improvement jobs, and a process that serves one operator, write it (ADR-060), so no
org's lesson reaches another's repo that way. Split memos are shared by every job as
they are: a memo holds goal types, their order, and counts, and no words from any
repo (ADR-011).

A pinned worker narrows its log reads too. It also reads events with no job on them,
which the daemon and CLIs write, unless the job belongs to an org.

**Something being down puts a job off.** `WorkerLink.defer` returns a job to the
queue for 30 seconds, then 2, 5, 15, 30, and 60 minutes. The claim is not counted
as an attempt, and the console can show why the job waits. After the last try it
is `blocked`. This covers GitHub, the database, the package registry, and a full
workspace. A refusal that needs a person still blocks at once.

**A resumed job says what it lost.** The commission, question, answer, and events
are in Postgres. The changed files are only in the worktree on the parking
worker's disk. A job goes back to the clone holding its worktree when it can.
When the holder is gone and no worktree is here, the job starts again from the
default branch with the answer, and the question it is given, in the log and to
the model, says which worker's files are out of reach. The answer also survives a
worker lost after claiming it.

**Each run of a job has a branch of its own, and the job has one pull request.**
The runs of a job can be in different clones, which do not see each other's
branches. So the queue's count of the job's claims is part of the name:
`tree/<job>`, then `tree/<job>-2`. A run with no queue counts what its own
checkout holds. A run starts from the default branch, so its work could reach an
earlier run's pull request only by force, over commits people may have reviewed.
So once any run of a job has opened one, the job is not run again. It is
`blocked`, before a clone is made or a model is called, with the address of the
pull request (`src/engine/job-pull-request.ts`). `open_pr` checks this again, for
the run that was at work when the other one opened it. The log is what says that
a pull request exists: one that was opened while the log could not be written is
not known of.

**Whose repos share a worker is said, not assumed.** A managed worker serving
every repo does not start without `CORELLIA_WORKER_ORGS`: a list of GitHub
owners, or `*` to accept the exposure below for every org.

**A worker's own secrets are closed to repo scripts, in the image.** The kernel
refuses other processes of the same user access to the environment and memory of
a process whose program that user cannot read. The image makes `node` runnable
but not readable, and `esbuild`, which `tsx` keeps running with the same
environment. A program that git starts for the factory gets none of them either,
on any host: git runs no hook of the repo's, and starts without the worker's
secrets (`src/library/repo-git.ts`).

## What is still exposed

Every job on a worker runs its repo's code as the worker's user. That code can:

- read and change every other clone in the workspace root, including work in
  progress on another worker sharing the volume;
- leave a process running that outlives its job, and read the next job's token
  from the askpass helper while a git command uses it;
- change the user's own git settings, which every later command on the worker goes
  by, and so send a push and its token elsewhere (a clone's settings cannot: a job's
  token is used from a repo made for the one command, `src/engine/objects-only-repo.ts`,
  and the helper that holds it answers for GitHub alone);
- name a filter in its clone's settings for git to run, which it could as well run itself;
- stop the worker;
- outside the image, where `node` is normally readable, read the worker's
  original environment, with every secret in it, through `/proc`.

File modes do not help, since it is all one user. Closing these needs a user or a
container per job, which is not built. Until then, `CORELLIA_WORKER_ORGS` should
name only owners who may see and change each other's code.

## Tradeoffs

- **More disk than one mirror per repo.** Concurrent jobs on a repo each have a
  full clone and install. A shared mirror would need its own locking, and
  worktrees would still need an install each.
- **Preserved work is cleaned up only by removing its repo.** A root full of
  abandoned worktrees stops taking new repos, with a message saying so.
- **Memory carries less.** What an org's repos teach stays with the repo it is
  about, even within the org.
- **npm only.** A repo on another package manager runs without its dependencies.
- **The image is larger** by a second copy of `node`, since changing a file's mode
  in a later layer copies it.

## Consequences

- Anything new a worker keeps between jobs must be narrowed in
  `src/daemon/job-runs.ts` and undone on release.
- The clones of a repo with no GitHub id in the registry are never purged, because a name may
  be another repo's by then. Eviction takes them in time.
- Another clone of a repo is another path, so nothing a job leaves for the next
  one may be filed by path (ADR-065 for knowledge, ADR-060 for memory).
- Resuming from the parked files themselves, on any host, needs them pushed or
  stored on park
  ([resume-interrupted-jobs](../issues/resume-interrupted-jobs.md)).
