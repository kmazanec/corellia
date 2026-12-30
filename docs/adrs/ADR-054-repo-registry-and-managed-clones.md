---
type: adr
title: "ADR-054: orgs choose the repos the factory works on, and workers bring their own clones"
description: Which repos the factory could touch was whatever checkout a worker had mounted. Make it a deliberate choice an org's admins record in the control plane. Installing the GitHub App only makes a repo reachable; enabling it in the registry is what lets it take jobs, and only an admin can. The registry follows renames by GitHub's id, drops a repo the moment the App loses it, and is the one place a repo's declared scripts come from. A commission is refused before it is queued when its repo is not enabled or its org has no model key it may spend, with who can fix it.
tags: [adr, repo-registry, control-plane, console, orgs, credentials, security, declared-scripts, worker, adr-016, adr-051, adr-052, adr-053]
timestamp: 2026-12-30T12:00:00-05:00
---

# ADR-054: orgs choose the repos the factory works on, and workers bring their own clones

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (additive columns and `corellia_repo_removals`, `src/substrate/control-plane-schema.ts`)
**Relates to:** ADR-016 (declared scripts, worktrees), ADR-042 (declared captures),
ADR-051 (control plane and workers), ADR-052 (who may see and do what), ADR-053
(per-job credentials), ADR-056 (claim rules)

## Context

A worker was pinned to one mounted checkout, and the control plane learned of a
repo only by a worker saying it served it. Adding one meant ssh, a clone, and an
edit to `.env`. With a public GitHub App (ADR-052), any account can also install the
factory on fifty repos at once, which must not mean fifty repos it works on, nor that
the operator pays for them.

So two questions need an answer that outlives any worker: does this org want the
factory on this repo, and whose model key pays?

## Decision

### The registry

**Installing grants access; enabling starts work.** `corellia_repos` holds one row per
repo an admin has enabled. Only a `ready` repo takes jobs. The commission checks it,
and the claim rules (ADR-056) check it again under the claim lock.

| Status | Meaning | Who sets it |
|---|---|---|
| `ready` | takes jobs | an admin enabling it |
| `disabled` | an admin stopped it; settings are kept | an admin |
| `revoked` | the App no longer covers it | GitHub's answer |
| `pending`, `error` | reserved for a worker preparing its clone | see below |

**Enabling takes an admin of the repo and of its org.** The org pays for the jobs, so
someone who only administers a repo cannot start spending. Configuring, disabling,
removing, and syncing take an admin of the repo. Reading its settings takes read access.

**A repo is known by GitHub's id, not its name.** Every sync asks GitHub, as the App,
for each registered repo by id, with a token that can read that one repo's metadata.
A rename moves the registration, the repo's jobs, and its envelope in one
transaction, and two repos that trade names do not collide. A different repo that takes
over a name inherits nothing: neither the old one's scripts, nor its envelope, nor its jobs.

The id goes wherever a decision is made about a repo, and the name is for people to read:

| Carries the id | So that |
|---|---|
| a job, from the registry when it is queued | a worker takes it only for the repo it was queued for, and only that repo's readers see it |
| a proposal, from the registry or the job it came from | the same, and its job is queued under the repo's name of the day |
| a person's access, from GitHub's listing | access to a repo is never access to the history of another that had its name |
| a job's GitHub token | it reaches that repo or none |
| a managed clone's directory (ADR-064) | two repos never share one |

**When a name passes to another repo**, the old one's queued and parked jobs end as
`blocked`, saying so, in the transaction that gives the name away. The claim rules and the
worker compare ids as well, so a job is held back even before the registry has caught up.

**A job without an id** is one of two things. With no org, it is the operator's, on a repo
that was not registered when it was queued: it goes by name, and only factory admins see
it. With an org, it is a row from before jobs carried ids whose repo was revoked or gone
from the registry when they were added: no worker takes it and only factory admins see it.
Every other old row got its id from the registry then, once.

**Losing access is final until an admin enables the repo again.** Uninstalling,
suspending, or deselecting makes it `revoked`. Getting access back does not undo that,
because nothing GitHub sends may start work. A repo is revoked on GitHub's own answer, or on
a signed webhook saying the App was removed or suspended. Otherwise, while GitHub cannot be
asked, nothing changes.

**Sync runs** on GitHub's webhooks, every ten minutes for hosts they cannot reach, and
when an admin asks. The default branch follows GitHub's unless an admin chose one.

**Every change of standing is an event.** `repo-status-changed`, with the repo and who
did it, commits in the same transaction as the row.

### Removing a repo

Disabling stops new jobs and keeps everything. Removing (`DELETE /api/repos/{owner}/{name}`,
`src/substrate/pg-repo-removal.ts`) is for a repo the org is done with:

| | On removal |
|---|---|
| the registration, its settings, its improvement envelope | deleted; a repo enabled again starts with none of them |
| queued and parked jobs, and one whose worker went silent | end `blocked`, saying who removed the repo and what to do if the work is still wanted |
| job records, the event log, spend, memory | kept: they are history |
| workers' clones | deleted by each worker ([ADR-064](ADR-064-repo-agnostic-workers.md)), unpushed work included |

- **It is refused while a job runs on the repo.** A run cannot be stopped from the console,
  and it may be about to push. The refusal says to disable the repo first and wait. The
  check holds the claim lock, so no job can start between it and the removal.
- **It goes by GitHub's id.** Another org's jobs, and those of another repo that had the
  name, are not touched. The operator's own jobs that name no id are for any checkout with
  that name, so they go on waiting for one.
- **It leaves a record**, `corellia_repo_removals`: the id, who, when, and how many times. The
  record outlives a new registration, and the count tells clones made before a removal from
  clones made after it without comparing clocks. A repo registered without an id leaves none.
- **The log has it as `disabled`**, if the repo was still taking jobs. That is what it now is to
  whoever follows the log, and the record says the rest.

### Declared scripts are code execution

A declared script is something a worker runs, so the registry treats setting one as
giving that power away:

- Only an admin of the repo sets them, on the repo and nowhere else. A commission has no
  such field, so someone with write access can ask for work but not choose what it runs.
- They pass the factory's own checks (`declaredScriptsProblem`,
  `validateDeclaredCaptures`) before they are stored: names, npm scripts, make targets, and
  in-bounds paths, never shell text. The listener checks them again.
- The control plane copies them onto the job when it is commissioned, so a job runs what
  was declared when it was asked for.

A repo may also set a ceiling: what a job gets when it names none, and the most one may
ask for.

### Who pays is settled before the queue

An org's admins save its model keys in the console. A key is offered to its provider
first, through a call that costs nothing. A refusal is reported and nothing is stored; an
outage or an answer the console cannot read is reported as exactly that, never as a bad
key. The value is sealed for that org and provider, with the same context the worker opens
it with, and no response, log, event, or error carries more than its last four characters.

The operator's own key is off for every org except the one that owns the App, which has it
from the start. A factory admin grants or withdraws it.

A commission, and an answer that would resume a parked job, is refused when the org has no
key its jobs may run on. The rule is one function (`modelKeyProblem`) that the console and
the worker's credential provider share. A key last checked over five minutes ago, or last
found faulty, is checked again first, so a topped-up key works at once. During an outage the
provider's last answer stands.

### What stays as it was

A deployment with no GitHub App has no orgs and no registry: it commissions on whatever its
workers serve (`CORELLIA_WORKER_REPOS`) and runs on the host's keys. So does a repo no
installation covers, commissioned with the operator token.

## Managed clones

How a worker with no checkout of its own prepares one for a registered repo is
[ADR-064](ADR-064-repo-agnostic-workers.md). It reads the repo's row through
`readRepoSettings` (`src/substrate/pg-repo-settings.ts`) and starts from the registered
default branch.

### Collaborators from outside the org

GitHub shows an installation to anyone who can use one of its repos, so people who are not
in an org appear under it. `/api/me` gives them the role `collaborator`, as it does anyone
whose membership GitHub does not confirm. They may do with a repo what its own permission
lets them, which includes commissioning. The org's spend, caps, billing, and keys are
refused, and a commission its caps cannot fund is refused without the figures.

## Consequences

- An org's repo that a pinned worker serves must now also be enabled before it takes jobs.
- A commission on an enabled repo no worker serves is queued and waits, where it used to be
  refused.
- `CORELLIA_WORKER_REPOS` must spell a repo as GitHub does, because the queue holds GitHub's
  spelling.
- A script removed from the registry is still on jobs queued before that.
- Only a factory admin can remove a `revoked` repo. Its own admins have no standing on it here
  once the App has lost it, as with disabling.
- A commission that races a removal can leave one job queued on a repo no longer registered.
  It is held, saying so, until someone cancels it or enables the repo.
- A suspension that is lifted again leaves every repo of that org to be enabled by hand.
- The console cannot tell whether a worker's host has a house key. An org granted one that is
  missing is told so when its job is claimed.
- A key its provider refuses mid-run is marked so at the next commission, not at once.
- An org's stored keys outlive an uninstall. Its members can no longer reach them; a factory
  admin can remove them.
- An App whose host supplies it through `GITHUB_APP_*` does not say who owns it, so no org
  starts with the operator's key.

## Alternatives considered

- **Enable every repo the App covers.** One step fewer, but installing on "all repositories"
  would hand the factory an org's whole estate.
- **Let the commission carry its scripts, checked against the registry.** Two sources for what
  a worker executes, and the check is the only thing between them.
- **Restore a revoked repo when access returns.** Convenient after a suspension, but then a
  replayed or mistaken grant starts work no one asked for.
- **Stop running jobs when a repo is removed.** One step fewer, but the console has no way to
  stop a run, and one cut off part-way through a push leaves a branch nobody asked for.
- **Trust the webhook's payload for renames.** It is quicker by one request, and wrong when
  deliveries arrive late or out of order.
