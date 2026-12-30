---
type: adr
title: "ADR-008: The Listener owns the decision-brief seam"
description: The Listener installs itself as the engine's single brief authority per run, unifying brief resolution and scope reservation under one actor.
tags: [adr, listener, decision-brief, human-seam, scope]
timestamp: 2026-06-10T21:16:39-05:00
---

# ADR-008: The Listener owns the decision-brief seam

**Status:** Accepted · **Date:** 2026-06-10 (decided iteration 2 review escalation; recorded retroactively) · **Stretch:** no · **Contract:** no
**Supersedes:** none · **Superseded by:** none

## Context

Iteration 2 built the Engine's `onBrief` handler and the Listener's
park/TTL/resume machinery in parallel; review escalated that the two halves
were uncoordinated — the Listener inferred parks from post-hoc event scans
while the Engine resolved briefs on its own, two authorities over one human
seam.

## Options considered

- The Listener installs itself as the engine's single brief authority per
  run — chosen.
- The Engine owns briefs; the Listener only observes events — rejected: the
  Listener owns scope reservations, and park-releases-scope-immediately needs
  the brief authority and the reservation owner to be the same actor.
- Freeze a Brief interface into `src/contract/` — rejected for now: neither
  surface is consumed by parallel builders yet; freezing prematurely is
  contract creep. Revisit when a second brief surface (CLI/daemon) exists.

## Decision

Exactly one brief authority exists per run. When a Listener manages the run,
it installs its handler as the Engine's brief authority and records parks
synchronously (scope released at park time, TTL owned by the Listener's tick).
The Engine's `onTimeout` defaults remain the fallback for engine-only runs
(tests, direct demos); the post-hoc event scan survives only for scripted test
engines.

## Rationale

A human seam with two authorities can double-fire or drop a brief — the
worst place in the system for a race. Single-authority-per-run is the
smallest rule that closes it, and keeping it out of the frozen contract until
a second consumer exists follows the freeze-when-shared rule rather than
freeze-by-reflex.

## Tradeoffs & risks

- The seam is a convention, not a type — a future surface could wire a second
  authority by mistake. The promotion path is named: when the daemonized
  listener or a CLI brief surface lands (iteration 6 arc), freeze the Brief
  contract then.

## Consequences for the build

- **Source of truth:** `src/listener/listener.ts` (authority installation,
  park/TTL), engine brief fallback in `src/engine/engine.ts`.
- Any new run-owner (daemon, replay harness) must install exactly one brief
  authority before spawning the tree.

## Amendment (2026-12-30): a question waits for the person it is for

The Listener gave every brief its `onTimeout` value the moment it was raised, so a
question that defaulted to `deny` was refused before anyone could see it.

**A brief says whether it waits.** `DecisionBrief.waits` marks a question only a
person can answer: an authority gate, the spend ceiling, a finding a judge
escalated, and a planner's own question. A brief without it records why a goal
stopped (an unknown type, a spent budget, repeated failure). It takes its
`onTimeout` at once and its parent re-plans, as before.

**The commission parks, whichever goal asked.** Goal ids start with their root's,
so the Listener finds the commission from the goal (`src/listener/question-desk.ts`).
A tree that ends with blockers waits on the last question it left open. A tree that
ends clean did not need the answer. A park is not a finished run and mints no
improvement work.

**Waiting ends.** Every engine or planner question gets 24 hours
(`PERSON_ANSWER_MS`). A model's own deadline is ignored, because it cannot know when
someone is at a desk. At the deadline the question takes its `onTimeout`: `deny`
closes it, anything else bounces it.

| Where the run is | Who waits, and who ends it |
|---|---|
| The daemon | It holds the park, sweeps it on its tick, and takes it up again after a restart |
| The queue | The job is `parked`, and any worker's sweep ends it |
| A script (`unattended: true`) | Nobody can answer later, so the timeout value applies at once |

**An answer goes on or ends it.** `deny`, or anything but a grant where authority was
asked for, ends the commission without another run. Anything else runs it again from
the top with every answer so far in the root's memories. An answer and the deadline
cannot both settle one question. Everything the Listener needs is read back from the
log (`src/listener/questions.ts`), so another worker can resume it.

The event contract gained two optional fields: `resumed.by`, who answered, and
`parked.heldBy`, set by a daemon on the parks it will take up again, so that it
leaves the queue's parks alone when both share a database.

Accepted costs: a tree that needs two grants asks for one at a time, and each answer
starts the work again.
