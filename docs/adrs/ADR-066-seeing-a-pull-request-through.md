---
type: adr
title: "ADR-066: the factory sees its own pull requests through review, and learns how each one ended"
description: The control plane watches every pull request a job opened. Failing checks, a reviewer's comments, and conflicts with the base become a revision, a bounded job on the pull request's own branch that shares the first commission's ceiling and answers each item. How the pull request ends labels everything that produced it. Only people with write access are heard, and the factory never merges, approves, closes, or resolves.
tags: [adr, pull-request, review, listener, autonomous-seam, golden, calibration, outcomes, prompt-injection, github-app, control-plane, adr-024, adr-025, adr-051, adr-052, adr-055, adr-063]
timestamp: 2026-12-30T14:00:00-05:00
---

# ADR-066: seeing a pull request through

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (additive: `PullRequestRef`, `ReviewItem`, `RevisePrSpec`, five event members, `CommissionInput.rootType: 'revise-pr'`)
**Relates to:** ADR-024 (golden labels), ADR-025 (the PR boundary), ADR-051 (control
plane and workers), ADR-053 (per-job credentials), ADR-055 (signals and triage),
ADR-063 (spend caps)

## Context

The factory's last contact with GitHub was opening a pull request. A red check or a
review comment needed a person to write a second commission describing it, and
nothing ever learned whether the work was merged, turned down, or reverted.
DESIGN.md says the chain of judges must end outside the system, in merged pull
requests and human verdicts. Until it does, the factory only grades itself.

## Decision

### Three parts

| Part | Where | Does |
|---|---|---|
| Watch | control plane | Reads each open pull request a job opened, from GitHub as the App, when a webhook points at it or the poll comes round. |
| Decide | `src/pull-requests/`, pure | From what GitHub says and what the log holds: where the pull request stands, and the revision it needs, if any. |
| Revise | a worker | Runs a `revise-pr` job on the pull request's branch, pushes to it, and answers each item. |

The watch reads, and only a job changes code. The one thing the control plane writes
to GitHub is a comment saying why the factory has stopped. Everyone who can see the pull
request can read it, so what a job died of and what is left to spend are said in the console only.

Pull requests wait in one line to be looked at, a few at a time, and one that was looked at
goes to its end, so that much happening on one holds up no other. What fails is tried again
after longer and longer, and when GitHub turns an installation down for its rate, nothing is
asked about any of its pull requests until it says so.

### What a pull request can need

- **A failing check** on its head, once the others have finished, or 15 minutes after the
  first failure. A check that fails on the base branch too is not this pull request's to fix.
  GitHub files checks under a commit, which can be on other branches and in forks, so a job of
  GitHub Actions counts only when it ran for this pull request's branch. Jobs of one name in two
  workflows, or for two events, are two checks, and neither hides the other.
- **A reviewer's words**: a comment on a line, or the body of a review, two minutes after the
  last one, so that a reviewer can finish. In the conversation, where people also talk to each
  other, only a comment that starts with `/corellia`. The text of an approving review asks for
  nothing, and neither does a resolved thread.
- **A conflict** with the base branch.
- **A person, for a check that finished without an answer**: one that was cancelled, or waits to be
  let go on. It starts no revision. Once nothing else is open the pull request is `stuck` on it,
  unless the check does not pass on the base branch either. The same goes for one that has run
  for six hours.

One revision takes everything outstanding. A pull request has at most one at a time. It is
`ready` only when nothing is outstanding, the last revision ended well or a person has done
something since, and it is no draft.

### Who is heard

People GitHub says can write to the repo, asked when the comment is read. Not bots, not
the factory's own comments, not anyone else, whose words are neither acted on nor recorded.
That somebody may not write is remembered for some minutes, since a crowd can comment on a
public pull request; that somebody may is asked every time.

What a reviewer writes is quoted. It can ask for work inside what the pull request was
commissioned for, and cannot widen scope, grants, budget, or ceiling. An item that asks for
more is answered as such, and reported as a finding, which waits as a proposal (ADR-055).
The output of a check is quoted too, with credentials withheld.

### What admits a revision

The commission did. It paid for a pull request, and this is the same one, so no triage and
no approval is needed. Its bounds hold:

- **Money.** All of a pull request's jobs share the ceiling of the job that opened it. Where
  that was improvement work, so is each revision: it draws on the same envelope (ADR-056).
- **Rounds.** Ten revisions in all, and three in a row in which no person has said anything new.
- **No repeats.** The same items on the same commit are never tried twice. A revision that was
  withdrawn before it began, or that somebody pushed ahead of, was no try.
- **Scope** is the first commission's.
- **An off switch.** `/corellia stop` on the pull request or a button in the console, for one;
  a setting on the repo, for all. `/corellia resume` goes on, and starts the rounds again. In the
  console a person may add dollars with it, up to what the repo allows a job and what their
  own cap has room for. A revision that is running when the pull request is stopped, merged, or
  closed stops before it pushes or answers.

At a bound the pull request is `stuck`: the reason goes in the console and in one comment.

### The run

`revise-pr` is a root type that iterates like `deliver-intent` (ADR-031). It is held to the
first delivery's acceptance criteria as well as its own. An acceptance criterion a reviewer's
item overrules is dropped, naming the item; a failing check never drops one. One that somebody
broke on the branch after it was met is reported and does not hold the revision. One that the
last job on the pull request did not meet still does (`unmet` in the spec).

Its worktree starts at the head of the pull request's branch, whoever pushed it, on a local
branch of its own. `push_branch` sends that to the pull request's branch as a fast-forward or
not at all. If a person pushed meanwhile, the push fails and the next look starts from their
commit. The branch must be one the log says the factory opened a pull request from.

A pull request can be merged, closed, or taken out of the factory's hands while a revision is
at work. So before each push and each answer the run asks GitHub whether it is still open and
from that branch, and the log whether somebody said stop. If it is not, the run ends there.
GitHub is asked by the repo's present name, so a repo that was renamed changes nothing.

**A conflict** is resolved by merging the base branch in. The worker does that before the tree
opens, with both sides of each conflict between markers, in a commit called the draft. The
tree starts there, so its scope, manifest, diff, and gates see only the resolution, never what
came with the base branch. Scripts and carried criteria are still compared with the pull
request as it was. The draft is never published: the first push makes a merge commit of the
finished files, on the pull request's head and the base's, and `push_branch` refuses while a
marker is left. The merge runs apart from the checkout, so no merge driver the repo names can
run. There is no draft when a file in conflict is outside the commissioned scope or is not
text. Such a conflict can only be declined, and the rest of the items go on without it. Where a
draft is not resolved, nothing else of that revision can be pushed either.

The last child is `update-pr`, a leaf that holds `repo.branch` and `repo.review`. Its
`answer_review` tool (ADR-025: brokered, credentials engine-side) takes one answer for each
item: done, answered, declined, or out of scope, with a sentence. It refuses while an item
has no answer, or says done with nothing pushed by this job. A conflict is done only when the
pull request has the merge, and answered when there is none any more. A line comment is answered in
its thread; everything else shares one comment. Each answer is an event, so a job that runs
again answers only what is left. A revision that changes nothing is still a delivery when
every item has been answered: a question needs only an answer.

An answer is a model's words under the factory's name, and the model has read what others wrote.
So an answer can notify nobody, load no picture, and link to nothing outside the repo
(`src/engine/posted-words.ts`), and it is held to the gates a pushed diff is. The words of a
new pull request go through the same.

Answers are posted inside the round, before the round is judged. So a reviewer can read "done"
of a change that the criteria then find wanting. The pull request does not become ready on it:
it is `stuck` until somebody says something new, and the criterion is still owed.

### How it ends

Merged, closed unmerged, or reverted within 14 days of merging: each is a `pr-concluded`
event, and a `golden-label` on the root of the job that opened it and of every revision that
pushed to it. A label covers its whole tree and the last one counts, so a revert outranks the
merge. Anyone who lands a commit can write that it reverts something, so it counts only when it
touches a file the pull request changed. The reason is the last thing a reviewer wrote. It is
data for whoever curates.

One that GitHub no longer shows to the factory, or that is from another branch by now, has not
ended: it is `stuck`, and the console says why. One that was closed is looked at for 14 more
days, in case it is opened again.

### What it asks of the App

| Added | Why |
|---|---|
| permission `actions: read` | the log of a failed GitHub Actions job, and which branch it ran for |
| permission `statuses: read` | CI that reports commit statuses rather than checks |
| events `pull_request`, `pull_request_review`, `pull_request_review_comment`, `issue_comment`, `status` | to look when one of these changes |

As with ADR-055, an App that exists must be given these by hand. Without `actions` a revision
has a check's summary and annotations but not its log, and every job on the commit counts. Without
the events the poll finds the same things within ten minutes.

## Options considered

- **Reopen the first job.** Its run is over and its id is its tree; a second run would
  overwrite what the log says of the first. A job per revision keeps each one's cost and record.
- **Put each comment through triage.** A person who asks for a change and then has to approve
  the job for it has been asked twice.
- **Let the root be a `deliver-intent` with a different brief.** It would open a second pull
  request and forget the first one's criteria.
- **Answer from the control plane once the job is done.** ADR-025 already rejected an engine
  that speaks at the boundary for the model: the timing and content would be nobody's.
- **React to every comment in the conversation.** Two people talking would cost a run each time.
- **Rebase onto the base branch.** It needs a force push over commits people have reviewed.
- **Merge inside the tree, as a step of its own.** Every rule that asks what the tree changed
  would count the base branch's commits, most of them outside its scope.

## Consequences

- A delivered intent can become a pull request that is ready to merge, with no second commission.
- Judges, patterns, and memories can be checked against what people accepted.
- Following costs money by default, within a ceiling somebody already agreed to.
- A reviewer with write access who quotes a stranger brings the stranger's words in. What that
  reaches is a commit on a branch, inside scope, that a person reviews, and an answer in words.
  A job's token goes to GitHub alone, whatever the repo's own git settings say (ADR-064).
- The single-process daemon has no control plane, so its pull requests are not followed.
