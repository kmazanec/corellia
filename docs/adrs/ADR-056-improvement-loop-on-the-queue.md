---
type: adr
title: "ADR-056: improvement work is a job kind on the shared queue, admitted at claim time against a stored envelope"
description: ADR-027 kept the improvement loop's two admission checks (product work first, dollars left) in one Listener's memory, which a fleet of single-job workers cannot share. Move them to the queue. A finished job's blockers become one `improvement` job on the factory's own repo; one set of pure claim rules, applied under the claim lock by every queue, decides when any job may run; and each improvement job's measured spend is charged to the repo's `corellia_envelope` row in the transaction that stops it. The same rules explain why a queued job is held.
tags: [adr, improvement-loop, jobs, queue, worker, envelope, admission, repo-registry, adr-027, adr-051]
timestamp: 2026-12-30T12:00:00-05:00
---

# ADR-056: the improvement loop on the job queue

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes (additive, `src/contract/jobs.ts`)
**Relates to:** ADR-017 (measured spend), ADR-025 (the PR boundary), ADR-027
(the improvement loop, whose admission this moves for queue workers), ADR-051
(control plane and workers)

## Context

ADR-027 turns a run's blockers into one `improve-factory` goal, run only while
no product work is waiting and the standing envelope has dollars left. Both
checks read one `Listener`'s memory. A queue worker (ADR-051) has its own
listener and runs one job, so it sees neither the other workers' jobs nor their
spend. Workers therefore ran with the loop off.

Two more rules decide whether a job may be claimed, and they meet in the same
place: a repo in the registry must be ready and belong to the job's org, and a
worker may serve every registered repo instead of a fixed list.

Admitting improvement jobs is only worth its dollars if such a job can finish.
An `improve-factory` goal could not: the listener ran it as `deliver-intent`,
its grants named tools a deciding goal never gets to call, and the push gate
judged the factory repo's whole history as if the tree had written it.

## Decision

### One set of claim rules

`src/substrate/claim-rules.ts` holds pure functions over the facts a queue
reads: active jobs, the registry, envelopes, and workers. `MemoryJobQueue` and
`PgWorkerLink` both call them while they alone may change the running set (a
promise chain, and the claim advisory lock). A queued job is held for the first
of these that applies:

| Hold | Rule |
|---|---|
| `repo-not-ready` | A registered repo must be `ready`, and an org's job runs only on a repo registered to that org. An unregistered repo runs only jobs no org owns: a fleet pinned to its own checkout. |
| `no-worker` | A live worker must serve the repo. `*` covers every registered repo and nothing else. A parked job's holder is the only worker that covers it while that worker is alive. |
| `waiting-on-product` | `improvement` and `maintenance` wait while a `product` job is queued or running on the repo. |
| `envelope-empty` | `improvement` needs dollars in the repo's envelope. |
| `scope-busy` | No running job on the repo holds overlapping scope. |

Among claimable jobs, product goes first, then the oldest. `HoldReporter.holds()`
returns the reason and one sentence for an operator, from the same functions, so
the explanation cannot drift from the behaviour.

**A parked product job holds nothing up.** It waits on a person, for as long as
that takes, and one unanswered question must not stop upkeep. The in-memory
listener already frees a parked intent's reservation for the same reason. When
the answer arrives the job is queued again and goes ahead of upkeep.

Whether the org has a usable model key is **not** a claim rule. The control plane
checks at commission time and the credential provider when a worker takes the job.

### The envelope

One `corellia_envelope` row per repo: a dollar limit, an optional period, what
the open window has spent, and when it opened (`src/substrate/standing-envelope.ts`).

- **Periods** are laid end to end from the first opening. A passed window resets
  to nothing spent; neither unused dollars nor an overrun carries over. Spend
  counts in the window open when it is charged. With no period there is one
  window, and only an operator raising the limit makes room, as in ADR-027.
- **Changing the terms** keeps the open window's spend. A new period length
  starts counting from the change.
- **Reserve.** A job with a spend ceiling starts only when the whole ceiling is
  available. While it runs its ceiling is committed; a job with no ceiling
  commits everything left. Two workers therefore cannot draw the same dollars. A
  job that has started before resumes on whatever is left.
- **The bound.** A claimed improvement job's `spendCeilingUsd` is the smaller of
  its own ceiling and what is left, so one tree overspends the window by at most
  the call that crosses the line.

**Charging.** Every way out of `running` (park, finish, interruption, lost lease)
charges, in the same transaction and under the claim lock, the tree's total
measured spend less what that job was already charged (`corellia_jobs.envelope_usd`).
Each dollar counts once, whatever the outcome.

### Minting

A worker's listener takes a `mintImprovement` callback instead of an envelope.
`src/daemon/improvement-loop.ts` builds it: the job id is `improve-<failed job id>`,
so a repeat adds nothing. Guards: improvement work never mints more of itself;
no envelope row means the loop is off; and a job owned by an org that does not
own the factory's repo mints nothing (`other-org`), because the commission quotes
that run's failures. The last guard is a deliberately strict default and the
easiest thing here to relax.

**The target is the factory's own repo**, named by `FACTORY_REPO_SLUG`: the job,
its envelope, and its org all come from it. Unset, the loop is off. The single
daemon builds in one repo, so it keeps its in-memory loop only when that repo is
the factory's own, and otherwise says at start that the loop is off.

A `rootType` field on the commission marks improvement work and makes the
listener run it as `improve-factory`. An id prefix cannot do that: a person may
name an intent "improve-login". The HTTP front door refuses the field.

### How `improve-factory` does its work

It only decomposes (`mustDecompose`, one grant: `spawn`). An `implement` child
writes the change and its test; an `open-pr` child ships them. The change so
passes the same checks and code review as any other, and no new grant exists. It
decides in one call with no tools, so the commission carries the evidence: the
blockers and a bounded extract of the failures the run logged
(`src/listener/run-evidence.ts`).

The push gate reads what a push would add to the remote, not history the remote
already has, and refuses when git cannot say.

## Options considered

- **An event-log tool for `improve-factory`.** Rejected: a goal that splits never
  runs a tool loop, so the tool would never be called.
- **Deriving envelope spend from the log on every claim** instead of storing it.
  Rejected: windows need a stored start anyway, and every claim would fold the log.
- **Reserving dollars in the row at claim time.** Rejected: a crash would strand
  the reservation. Running jobs already say what is committed.

## Consequences

- **Improvement jobs need a worker that serves the factory's repo.** A fleet
  pinned to a product repo queues them and reports `no-worker`.
- A running improvement job has empty scope (it chooses files itself), so product
  work commissioned on the factory's repo meanwhile waits for it.
- Spend an endpoint does not report is not charged (ADR-017).
- Terms in the environment are published at every worker start and replace terms
  set in the console.
- **A repo-specific lesson is not stored yet.** That route spawns
  `promote-memory`, whose text lands in the log but not in project memory: the
  engine never fills a report's `lessons`. Project memory on the shared log is
  also not separated by repo or org, so storing it needs that first.
- `event-log.read`, still held by `propose-pattern` and `consolidate-memory`,
  maps to no tool.
- `implement`'s own content check refuses files that mention finding ids or
  build plans, which several of the factory's older source files do. An
  improvement cannot edit those files until their comments are cleaned.
