---
type: adr
title: "ADR-055: work nobody commissioned waits as a proposal, and a person's approval makes it a job"
description: Findings, merges, failing CI, and labelled GitHub issues become proposals on the event log. Pure rules merge, reject, or hold each one; approving it queues its job in the same Postgres transaction, so it runs once. Webhooks only say where to look, GitHub is read back as the App, and a poll gives the same result without them. A merge proposes one refresh of the repo knowledge it put out of date. Text from outsiders sits in one quoted field and sets nothing.
tags: [adr, listener, admission, triage, proposals, merge-channel, knowledge-refresh, signals, webhooks, github-app, prompt-injection, control-plane, adr-019, adr-027, adr-051, adr-052, adr-056]
timestamp: 2026-12-30T12:00:00-05:00
---

# ADR-055: listener channels and admission triage

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (additive: `Proposal`, `proposal-updated`, `CommissionInput.rootType`)
**Relates to:** ADR-019 (knowledge verified on read), ADR-027 (the one other
work the factory admits by itself), ADR-051 (control plane and workers), ADR-052
(the GitHub App), ADR-056 (job kinds and claim rules)

## Context

DESIGN.md gives the listener four inputs: commissions, external signals, merges,
and blockers. Only commissions and blockers had a path. What a tree noticed
outside its scope was joined into a report nobody was asked to read, and repo
knowledge never heard about a merge.

DESIGN.md also says the factory never approves its own work queue. So the missing
channels need somewhere to wait for a person first, and three things make that
harder than a list with a button. The same event arrives several times, by webhook
and by poll. Two people may approve at once. And the text of an issue or a check
name is written by strangers, on its way to a model that can edit code.

## Decision

### Proposals are events; a lock makes decisions happen once

A proposal is a `proposal-filed` event, changed by `proposal-updated` and closed
by the first `proposal-decided`. There is no table.
`PgProposalQueue` (`console/server/src/proposals/`) makes every change in one
transaction: it takes the proposals advisory lock, reads the proposals of the repo
concerned from the log, applies the rules, and appends. **An approval inserts its job in that
transaction**, through the code that commissions use, with the proposal's kind and
org. The job's id is the commission's, chosen when the proposal was filed, so the
primary key would refuse a second job even without the lock.

**An approved proposal runs on the terms a commission would** (ADR-054). Its repo
must be enabled and still the org's, and the org must have a model key its jobs may
spend; otherwise it stays open and the answer says who can fix that. The repo's
declared scripts and captures go on the job. The factory's own price gives way to
the repo's ceiling, while a figure the approver typed above it is refused. The
operator's standing permission to refresh is held to the same terms.

A decision names the `revision` the person read. If the proposal has changed
since, the answer is 409: text that was swapped in after reading is not approved.

A proposal belongs to a repo by GitHub's id (ADR-054). It follows the repo through a
rename, and is never shown to, or approved on, another repo that takes the name.

### Triage

`src/triage/` holds pure rules. A sighting carries a dedupe key (one issue, one
branch's CI, one repo's knowledge) and a digest of its evidence. In order:

| Outcome | When |
|---|---|
| merge into the open proposal | One with the same key, repo, and org is open. New evidence replaces the old. |
| merge into the job | The approved job for that key has not finished. A refresh only joins one still queued, which will read the merge. |
| reject | A person decided the same digest in the last 30 days, the same key was proposed or changed 10 times in the last hour, or 20 proposals already wait on the repo. |
| hold for a person | Everything else. |
| accept | Only a knowledge refresh, and only on repos the operator names in `CORELLIA_AUTO_REFRESH_REPOS`, one hour after it was filed. |

The reason is on the event each time.

**What a stranger can put on the log is bounded**, since anyone who can edit an issue
can make sightings. One that changes nothing is not recorded. Neither is a refusal the
log already explains: one for evidence a person has decided, or for changing too often.
That a repo has too many waiting is said once of each key. An open proposal takes new
evidence at most 10 times an hour; after that the latest is taken by the first poll that
finds room, which reads the issue or the checks as they then are. A merge that adds a
category to an open refresh is always taken, because no later poll would bring it back.

Triage withdraws a proposal whose cause is gone: CI passes, or the issue
is closed or unlabelled.

**The default starts nothing.** The one setting covers refreshes alone because
they write nothing to a repo and have a fixed ceiling. It is the host operator's
to set, not an org's, since it lets a merge spend money.

### The merge channel

The control plane compares the head of the branch jobs start from (GitHub's default
branch, unless the repo's admins chose another) with the last one recorded, so lost
deliveries and bursts are covered. The changed paths are matched against
the knowledge that repo's jobs have recorded: a path an artifact points at, or a
file whose kind decides a category (a lockfile for `deps`, a lint config for
`conventions`, a source file added or removed for `architecture`). Knowledge that
was never built is never proposed. When nothing matches, the merge is recorded and
makes no work. When GitHub's file list is cut short at 300, all built categories
count as touched.

A refresh is one job of kind `maintenance` with `rootType: 'map-repo'` and a list
of categories. The claim rules need no change: it waits for product work. The
engine splits it into one `map-repo` child per category without asking a model,
judging a plan, or recording a pattern, and does not merge the children into one
artifact, because each has recorded its own.

Two gaps had to close for that to leave anything behind. Recording learned
artifacts was wired only through the coverage gate, which an operator can turn
off. It is now separate and always on. And an artifact was filed under a
`repoRoot` the model wrote; the engine now stamps the repo and the commit
(ADR-065). Artifacts recorded without a repo's name are not refreshed.

### Signals

A webhook is trusted to say which repo to look at. Everything acted on is read
from GitHub as the App, with tokens for one repo that can only read. Repos that
are not `ready`, or whose owner is no longer the org that enabled them, are not
looked at. The poll makes the same reads every ten minutes. The access webhooks of
ADR-052 are handled first and unchanged; signals are a separate module after them.

- **CI:** any check on the default branch's head that failed or timed out.
- **Issues:** open issues carrying the label `CORELLIA_ISSUE_LABEL` (default
  `corellia`). A label is not a sign of trust: an issue form can apply one for
  whoever files it. That is why an issue waits for a person like anything else.

### Text from outside

Scope, budget, ceiling, root type, kind, repo, org, title, and description come
from constants and the registry. What an outsider wrote goes in
`spec.evidence` and nowhere else, not even a title, because titles reach prompts
unquoted. There it sits between two marker lines, with `> ` before every line, cut
at 4,000 characters, with other line separators normalised, invisible characters
removed, and provider control tokens broken up. `spec.provenance` is set
explicitly so the search for a source issue does not read the quote. Findings are
quoted the same way, since a tree can repeat what it read.

A person approving may change the title, description, constraints, scope, intent,
budget, and ceiling. Any other field is a 400.

### Who may decide

People see the proposals of repos they can read, under the org that owns them, and
need write access to decide: approving spends what commissioning would. A hidden
proposal answers 404 exactly as a missing one does. One that belongs to no org is
the operator's.

### The App asks for more

| Added | Why |
|---|---|
| permission `issues: read` | to read labelled issues back; nothing is written to them |
| event `issues` | to look when one is labelled, edited, or closed |
| event `push` | to look when the default branch moves |
| event `check_suite` | to look when checks on it finish |

**Existing installs must approve the permission** on GitHub, and an App that
already exists must be given both by hand; a manifest only shapes new ones. Until
then merges and CI work, by poll if need be, and issues are skipped with one log
line.

## Options considered

- **A `corellia_proposals` table.** Row locks would replace the advisory lock, but
  the log would stop being the record of what was proposed and decided. Two partial
  indexes on the log give most of what a table would: a change reads only its repo's
  proposals, and each costs the same to read however often it was updated.
- **Trust signed webhooks.** Fewer calls. A replayed old delivery would then
  reopen settled work, and hosts GitHub cannot reach would need a second path.
- **Let a model triage.** It would read hostile text to decide what it may do.
- **Start a refresh on every merge.** DESIGN.md calls refresh an optimisation;
  reading verifies knowledge anyway. Spending by default is the wrong side to err on.
- **One proposal per category.** A lockfile change would ask a person three times.

## Consequences

- The factory hears about its repos and its own findings, and a person decides
  with one click. An operator who allows refreshes gets warm knowledge at up to
  one job per repo per hour, one dollar per category.
- A model could still be talked round by quoted text. What that can reach is a
  pull request, within the approved scope and ceiling, that a person reviews.
- Artifacts are filed under the checkout's path on disk, which differs between the
  clones a managed worker keeps of one repo (ADR-064). Whoever turns the coverage
  gate on in deployment has to file them by repo name first
  ([knowledge-gate-off-in-deployment](../issues/knowledge-gate-off-in-deployment.md)).
- Decided proposals stay on the log and are read with their repo's open ones, so a
  change takes longer on a repo with thousands of them. The console lists the newest 200.
- An org's proposal filed without a repo id can be seen by factory admins and approved
  by nobody. What prompted it is proposed again.
- CI that reports commit statuses rather than checks is not seen.
- The single-process daemon has no queue and no control plane, so no proposals.
