---
type: iteration
title: "28.14 — The loop tells the truth: done, stuck, or in need of a person"
description: A commission's own checks bind, failures that predate the tree are set aside and reported, and a question for a person waits for one.
tags: [milestone-loop, acceptance-criteria, human-gate, decision-brief, listener, risk]
timestamp: 2026-12-30
status: landed; live proof pending
---

# 28.14 — The loop tells the truth

Issues: [operator-checks-are-optional](../../issues/operator-checks-are-optional.md),
[baseline-red-checks](../../issues/baseline-red-checks.md),
[escalations-deny-themselves](../../issues/escalations-deny-themselves.md).
Decisions: amendments to [ADR-032](../../adrs/ADR-032-acceptance-criteria-verify-on-read.md),
[ADR-031](../../adrs/ADR-031-milestone-iteration.md),
[ADR-008](../../adrs/ADR-008-listener-owns-brief.md) and
[ADR-010](../../adrs/ADR-010-risk-gating-policy.md).

## What landed

- **Done means the commissioner's checks passed.** `src/library/commission-checks.ts`
  adds each declared script and capture to the round's criteria. `optionalChecks` on the
  commission offers one without binding it. A round with no criteria is never done.
- **Red before is not red because of.** `src/engine/base-checkout.ts` runs a red script
  on the starting commit, `src/library/script-failures.ts` compares the failures, and
  `src/engine/milestone/standing-failures.ts` sets aside only what is unchanged.
- **A question waits.** `src/listener/question-desk.ts` holds it under the commission
  that asked, and `src/listener/questions.ts` reads questions, answers and grants back
  from the log. The authority gate asks before it denies.
- **Closing is honest.** The webhook says "Decision needed" only while a question is
  open. `npm run commission:run` prints standing failures, findings, and the questions
  nobody was there to answer.

## Decisions made while building

- **A grant covers paths, not a goal id.** The work starts again after an answer and may
  be split differently, so a grant tied to one goal would be asked for twice.
- **Files behind a closed gate stop the tree from being done**, even when every criterion
  passes. Otherwise partial delivery would ship what the gate was about.
- **A model's deadline is ignored.** Every question gets 24 hours. A model cannot
  write an authority question either: only the engine's gate says what a grant allows.
- **An improvement job that finds the harness is not at fault parks too**, so the
  operator sees what they have to fix.
- **Comparison errs towards "new".** Any count that rose, or any output that cannot be
  read, leaves the criterion unmet.
- **Two optional fields on frozen events**: `resumed.by` and `parked.heldBy`. The second
  keeps a daemon from taking up the queue's parks when both share a database.

## Proof

Hermetic: real listener, engine, gates and git repo, scripted brain. Each bug was
reproduced by a failing test first. `tests/integration/` holds one file per bug:
`commission-checks`, `standing-failures`, and `questions-reach-a-person`, which also runs
the queue with two workers, a daemon restart, a refusal, two grants in a row, and two
commissions on one engine.

## What remains

- The queue records neither who answered nor that an ignored gate was a denial. Both
  need changes in the worker loop and the job queue, listed in the issue.
- A tree that needs two grants asks for one at a time and starts again after each.
- An answer reaches the root's planner, not the goal that asked. A child's judge can
  escalate the same finding again unless the planner writes the answer into the plan.
- A goal that is not a milestone root can still deliver the modules around one that was
  stopped at emission.
- A live run of each: `smoke` bound, a red `test` reported, a grant from the console.
