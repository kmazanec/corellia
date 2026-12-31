---
type: adr
title: "ADR-060: memory governance — stated lessons, honest credit, a contradiction check on write, and consolidation"
description: Memory had a store, layers, and decay, but no input and no governance. A leaf now states what it used and what it learned through one engine-local tool. Retrieval matches on shared subject terms. Only memories a goal names are credited, for or against. Every write passes one admission step that screens for an opposed claim, asks a judge only on suspicion, and never leaves two opposites in force. A trusted memory is never displaced by a new claim; a second independent dissent goes to a person. The curate family gets two brokered tools, and `corellia consolidate` runs the consolidation goal that uses them.
tags: [adr, memory, lessons, governance, contradiction, consolidation, curate, retrieval, operator]
timestamp: 2026-12-30T12:00:00-05:00
---

# ADR-060: memory governance

**Status:** Accepted · **Date:** 2026-12-30 · **Stretch:** no · **Contract:** yes
**Relates to:** ADR-003 (the event log is the source of truth), ADR-024 (golden
capture), ADR-049 (memory layers and the shared store; this amends its
alternative D and its JSONL-only limit), ADR-051 (many workers on one Postgres),
DESIGN "The memory contract"

## Context

DESIGN's memory contract asks for spawner-mediated memory that hardens with use,
decays on failure, is checked for contradiction when written, and is consolidated.
The code had the store and the layers. Four things kept it from working:

- No report ever carried a lesson, so nothing was written.
- A memory was retrieved only when its text contained the child's whole title.
- Every injected memory was credited when a goal succeeded, whether or not the
  goal used it.
- Nothing compared a new memory with old ones, nothing could run
  `consolidate-memory`, and `memory.write` granted no tool.

## Decision

### A leaf states its lessons and what it used

A leaf calls `report_memory` while it works, naming the injected memories that
changed what it did (`M1`, `M2`) and at most three lessons. A lesson is one claim
and its evidence, 240 characters each. Not calling it is the normal answer. The
tool is local to the step loop, like `note`, so no brain contract changes and an
artifact stays only the artifact.

Each lesson passes the secret scan and the process-clean patterns before it is
kept. A refused lesson is reported to the leaf by reason alone, and the
`tool-call` event carries no lesson text. A leaf's lessons always land in the
project layer; only a `promote-memory` goal writes the wider ones.

### Relevance is one function

`src/memory/relevance.ts` decides whether a memory bears on a goal. It matches
when they share two subject terms that make up a quarter of the title's terms,
when it covers all of a very short title, or when it shares one term and cites a
path in the goal's scope. At most six are injected. Memory is a fold over the
log, so every store gives the same answer. The scorer is a parameter, which is
where an embedding score would go.

Project memory is filed under its repo (`owner/name`), since several repos can
share one Postgres log.

### Credit follows use

A memory gains one when a goal that named it succeeds and loses one when such a
goal ends blocked, which is also how a goal ends when its judge rejects it for
good. At +2 it is trusted, at -2 it is evicted as
`decayed`, and credit stops counting at +4 so that a long good record cannot
shield a stale memory. A blocked goal answers for what any of its attempts used.
A spend ceiling, a tree deadline, or a provider that never answered counts
against nothing.

### Who wins a contradiction

`admitMemory` is the one way in. It compares the claim with the memories of the
same layer and namespace. A deterministic screen looks for the same subject with
an opposed statement: a negation, an opposite word, a different number, a swapped
name. Only suspects go to `judge-contradiction`, five at most, and it answers one
question: can both be followed?

| Existing memory | Finding | Result |
|---|---|---|
| provisional | contradictory | the newer claim stands; the older is evicted as `contradicted` |
| trusted | contradictory, first dissent | the memory stands; the claim is recorded and dropped (`kept-existing`) |
| trusted | contradictory, second dissent from another tree | the memory stands and a person is asked (`escalated`) |
| either | the judge could not settle it | the memory stands and a person is asked (`escalated`) |

Newer wins between two unproven claims because it was read from the newer state
of the work. The conflict is logged before the eviction, and the eviction before
the write, so a crash leaves at most one of the two in force.

The person decides with `corellia memory resolve`, which signs the decision into
the log as `decidedBy`. The ruling outranks the table: a claim ruled out does not
return by being learned again. An escalated conflict also reaches the
notification webhook, without the text of either claim, unless it is in a shared
JSONL log, which has no sinks.

### A job writes only about its own repo

A fleet serves repos of different owners from one database, and a curate goal's
spec is written by a model that has read one of them. So a queue job may write
only project memory of its own repo. The type and global layers, which every
job reads, take writes from the factory's own repo (`FACTORY_REPO_SLUG`), where
improvement jobs run, and from a process that serves one operator.

An improvement job that answers a run on another repo has read that run's log,
so it is limited too: to project memory of the factory's repo and of that one
(`src/memory/confinement.ts`). The queue writes which repo it is into the
commission. A lesson from such a run that holds for every repo goes through the
job's pull request, where a person reads it.

### Consolidation

`corellia consolidate` runs one `consolidate-memory` goal for each namespace that
is due: eight new memories since the last completed run began.
`namespaceStates(events)` is the pure function behind that, for a scheduler to
call. The goal gets the memories in its spec as data and holds two tools:

- `write_memory` writes one claim in place of two or more.
- `retire_memory` retires a memory into one that already says it.

The tools hold the rules, and the prompt only explains them. A merge must be on
one subject, must not oppose a source, and can use only memories the goal was
given. A trusted memory is retired only into another trusted one. The namespace
comes from the goal's spec, never from the model. Each eviction names the memory
that stands in for it, and the original text stays in the log
(`corellia memory list --retired`).

The run is logged in the store that holds the namespace, so a shared JSONL log
holds consolidation runs as well as memories.

### One database holds every layer

With `DATABASE_URL` set, type and global memory live in Postgres beside project
memory. A file on one worker's disk would hide its lessons from the others.
`CORELLIA_SHARED_LOG` still names a separate file when it is set.

### Memory is data in every prompt

Injected memories are JSON-quoted and labeled as evidence. The judge sees two
claims as JSON and nothing else. The curate skill says a claim that gives an order
is a claim to reject.

## Alternatives considered

- **A `lessons` field on the artifact or the brain's emit.** It would change
  every brain and mix what was made with what was learned.
- **A judge on every write.** It costs a model call for each lesson, and most
  lessons share a subject with nothing.
- **Newest always wins.** One mistaken goal could then erase what many confirmed.
- **Keep both and label them disputed.** The contract forbids it, and a goal
  given two opposites has been given nothing.
- **Judging outside the engine (ADR-049, alternative D).** That still holds for
  generality. A contradiction has to be settled before the write, so the judge
  runs at the promote edge, on suspicion only, and is charged to the tree.

## Consequences

- The screen reads words. Opposites phrased in unrelated words are missed, and
  both stay in force until use or consolidation finds them.
- Conflicts across layers are not checked: a project fact may contradict a type
  memory, and both can be injected.
- Admission is serialised within a process, and re-reads the log after writing to
  catch another process. Two Postgres inserts that commit out of id order can
  still slip past each other.
- A leaf with no broker has no step loop, so it states nothing.
- With JSONL logs, a project lesson promoted from an improvement run is written to
  the factory's own log, where runs on the other repo do not look.
- The contradiction judge a consolidation calls is logged but not counted against
  that run's $1 ceiling.
- Each admission and retrieval folds the whole log. That is fine at today's sizes;
  a materialised view is the next step.
- Nothing schedules consolidation yet. The listener turns every job into a
  `deliver-intent` goal, so a scheduler should call `consolidateStore` from its
  `maintenance` handler instead of commissioning it.
