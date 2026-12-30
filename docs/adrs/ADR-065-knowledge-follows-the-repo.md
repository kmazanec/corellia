---
type: adr
title: "ADR-065: what the factory learns about a repo is filed under the repo, and learning it has a purse of its own"
description: Deployed engines now map a repo before they split work on it. The map is filed under the repo's name instead of a directory's path, so another clone or another worker finds it, and it is read only through the store each job was given. The engine writes down which repo and which commit was read; the model is not asked. Learning may use a third of a tree's money and time, starts only what that can pay for, and never fails the work it was for.
tags: [adr, architecture, knowledge, coverage-gate, comprehend, worker, daemon, budget, replay, tenancy]
timestamp: 2026-12-30
---

# ADR-065: what the factory learns about a repo is filed under the repo

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (additions only, listed below)
**Relates to:** ADR-017/033 (the dollar ceiling), ADR-019 (artifacts are
validated, not trusted), ADR-029 and 039 (what the gate asks for), ADR-040 (dive
to build), ADR-041 (a map split into parts), ADR-046 (the tree's deadline),
ADR-053 (per-job credentials), ADR-055 (refresh on merge), ADR-064 (clones per job)

## Context

The coverage gate makes a split wait for a map of what it does not know about the
repo. Only the example scripts turned it on. The daemon and the workers planned
without it, for four reasons:

- The wiring was bound to one checkout when the engine was built. A worker has one
  engine and a different checkout for each job.
- Artifacts were filed by the checkout's absolute path. ADR-064 gives a repo a new
  path per clone, so a second job would not have found the first one's map.
- Nothing limited the gate's spending except the ceiling of the whole tree. A map
  has cost about fifty cents, and a job may have a ceiling of one dollar.
- The commit an artifact was made at was whatever the model wrote. One wrote a
  tool-call id. Such a map looks out of date to every later job, and each pays to
  check it or make it again.

## Decision

**Filed under the repo's name.** `knowledgeKey` (`src/memory/repo-key.ts`) gives
`owner/name` from a hosted `origin`. Without one it is the directory's name and the
repo's first commit, and without a commit, the path. Artifacts, region facts, and
`knowledge-checked` events carry it as `repo`; `repoRoot` stays as a record of where
the reading was done. Everything that touches the disk uses the checkout in hand:
whether a region exists, the current commit, and self-validation.

**Who may read it is the store's business.** Knowledge is written to and read from
the store the job was given, which already holds only what that job may see
(ADR-064). The name says which of those events are about this repo. It is not a
permission, and nothing here compares orgs.

**The wiring comes with the job.** `Engine.bindJob` takes it beside the brain and the
sandbox, and it is dropped with them.

**The engine says what was read, and at which commit.** Where `knowledge-written` and
`knowledge-facts-written` are appended, the repo, the commit, and the region a dive was
sent to replace anything the artifact says. The same happens to the merged artifact
of a map or dive that was split; the parts of a split map are not filed, since each
would pass for the whole. The schemas and the skill no longer ask the model for these.

**Uncommitted changes have no commit.** When a file in what was read (the whole repo for
a map; the region and the files its facts cite for a dive) differs from the worktree's
last commit, the stamp is `<commit>+uncommitted`. That is no commit's name, so nobody
takes it for one. The next job checks such a map against its own checkout, which costs
no model call, and does such a dive again.

**Fresh means the same commit, or proof that nothing relevant changed.**

| | At another commit |
|---|---|
| Map | its category's checks run on the checkout in hand; it is made again if they fail |
| Region facts | good while `git diff` shows no change to the region or to a file they cite; otherwise the region is read again. A commit this checkout lacks counts as a change |

A split checks only the maps it needs. One nobody here reads can wait.

**What the gate asks for is unchanged.** Work with a scope gets a dive into each
existing region it names. Whole-repo maps are asked for only when the goal and all its
building children have no scope. Most deliveries therefore pay for one or two dives,
and only broad ones for maps.

**Learning has a purse** (`src/engine/comprehension-purse.ts`). It holds a third of the
tree's ceiling. Each batch gets a third of the time left, and nothing starts when that
is under two minutes. Before starting, a map is priced at $0.50 and a dive at $0.15, and
what the purse, or a third of the money the tree has left, cannot cover is not started:

| Ceiling | May learn |
|---|---|
| $1 | no maps, up to two dives |
| $15 (default) | up to ten maps |

What costs more than its estimate stops when the purse is empty. The purse is part of
the tree's ceiling and of its org's caps, not an addition to them.

**Learning never fails the work.** A map or dive that was skipped, ran out, or failed
leaves a finding on the split ("Went on without: …"), and the children that waited for
it run. Nobody is asked about it, and a person's queue never fills with it.

**It says so.** `gate-checked` reads "mapping the repo first […]" and "no budget to
map […]" in `corellia logs` and in the console, ahead of the goals that do it.

**On by default, with a switch.** `CORELLIA_KNOWLEDGE=off` turns the gate off for the
daemon or a worker. The scripts that build their own engine choose for themselves.

**Replay takes learning from the log.** A recorded split already lists the children the
gate added, marked `comprehension`, and the replay adds none of its own. It charges the
marked ones to the purse and stops them where the recording did.

## What happens to older logs

They still parse. Artifacts with no `repo` are shown on the job that wrote them and are
used for nothing else: they are not served to a job, checked, or proposed for refresh.
Matching their paths to repos would be a guess, since a path can hold another repo now.
Each repo is learned again once.

## Contract additions

`KnowledgeArtifact.repo`, `RegionFacts.repo`, `ChildPlan.comprehension`, and on events
`gate-checked.skipped`, `knowledge-checked.repo`, and the `budget-exhausted` dimension
`comprehension`. All are optional, and older readers can ignore them.

## Tradeoffs

- **The default rests on reasoning, not yet on a measurement.** The first job in a part
  of a repo is slower and dearer. Whether its result is better has not been measured;
  `npm run live:knowledge` does it, and the switch is there if it says no.
- **The estimates are rough.** They come from a few recorded runs. Too low, and work
  stops at the purse with its cost spent; too high, and small jobs learn nothing.
- **Two first jobs at once both pay.** Neither sees the other's map until it is written.
- **A dive is done again for any change in its region**, however small.
- **Knowledge learned on a tree's branch** carries that branch's commit. Elsewhere a map
  is checked and a dive is done again until the branch is merged as it is.
- **A renamed repo starts over**, and so does one whose `origin` is added later.

## Consequences

- A new reader of knowledge goes through `src/engine/filed-knowledge.ts` and passes the
  job's store. It never matches on `repoRoot`.
- If a repo changes hands, keeping its old knowledge from the new owner is up to the
  job's log scope (`src/daemon/job-runs.ts`), as it is for every other event.
- When a pinned checkout moves to another commit while a tree runs, an outdated map is made
  again before integration. The log does not hold the commit, so a replay stops there and says so.
