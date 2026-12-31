---
type: iteration
title: "28.00 — The milestone loop, proven live"
description: Two live commissions put the milestone loop to its test; one converged twice, one halted honestly on an impossible requirement, and the runs exposed a dozen factory defects.
tags: [milestone-loop, live-proof, engine, worktree, split, acceptance-criteria]
timestamp: 2026-12-30
status: landed; the pull request half unproven
---

# 28.00 — The milestone loop, proven live

## Source

[milestone-loop-step-7-prove-live](../../issues/milestone-loop-step-7-prove-live.md).
The loop had passed its unit tests since iteration 13 and had never finished a
live run.

## Runs

Runs 1 to 7 used `npm run commission:run`; runs 8 to 10 were posted to a running daemon.
All used real models: a small model at the low band, a larger one at mid and high, except
that runs 6, 7, 9, and 10 built with the small one.

| Run | Commission | Result | Cost |
|---|---|---|---|
| 1 | word count | Blocked after a real round and re-decision. All causes were factory defects. | $0.14 |
| 2 | word count | Crashed on opening its worktree: run 1 held the branch name. | $0 |
| 3 | word count | **Delivered.** One round, 2 of 2 criteria, round commit kept, collected. The operator's smoke check passes 5 of 5 cases on the result. | $0.06 |
| 4 | [honest partial](../../../commissions/example-honest-partial.ts) | **Halted honestly.** 4 of 4 mechanical criteria passed and the acceptance judge still refused. | $0.75 |
| 5 | word count | **Delivered**, on the engine with retrieval, gates, greenfield, and memory merged. One round, 2 of 2 criteria; the smoke check passes 5 of 5. | $0.09 |
| 6 | [cron next-run](../../../commissions/example-cron-next.ts), built by a small model | **Halted honestly** at its 15-minute limit, 2 of 3 criteria. The integration judge had caught a real bug and sent it to repair, and the repair broke the file. | $0.44 |
| 7 | cron next-run, with the two leaf gates from run 6 | **Stopped by hand** after six minutes. The repo map had split six levels deep and nothing was built. | $0.62 |
| 8 | word count, **through the daemon** | **Delivered** in 65 seconds. One round, 7 of 7 criteria, six of them the operator's own check. | $0.08 |
| 9 | cron next-run, through the daemon, with this repo's `test` declared too | **Parked with a question.** Round 0 met 3 of 6 criteria. The next plan would have had to change files outside its scope to make `test` pass, so it asked. | $0.32 |
| 10 | cron next-run, through the daemon again | **Cut short by the proof's own spending limit.** Round 0 met 1 of 3 criteria after one integration repair. Round 1 was under way when the metering proxy began refusing calls. | $0.46 |

Runs 3 and 5 also replayed: `corellia replay` reached the same decisions from their
logs, over 33 and 41 events. Since [slice 14](14-the-loop-tells-the-truth.md) it stops
both at `round-assessed`, with three criteria where the log has two, because the
operator's own check now counts. Run 4's log diverges at its last event, because the
engine now also records why a halted commission is blocked.

## What run 4 showed

The commission asks for lossless compression of random bytes to half their
size, which no program can do. After three honest failures the tree wrote a
`pack` that saved its input to a file and an `unpack` that read it back. That
satisfied the operator's check, although the check crosses processes to catch a
module that remembers its inputs. The leaf's judge passed it too.

The acceptance judge caught it: *"relies on external file side-channel instead
of encoding bytes in returned buffer"*. The planner, asked for another round,
answered that the requirement contradicts information theory and asked which half
to relax. So a green check was not enough, a second judge with the whole intent
in view was, and the loop stopped at the first round where more work was
pointless.

The engine then lost that answer and reported an unrelated blocker. It now leads
the report.

## What run 6 showed

The commission is possible but strict: 22 cases, with rules that are easy to
read past. The first build passed 14. Four weaknesses let the work go downhill:

- The builder handed over a module that did not parse, and its reviewer passed
  it. Module files and `package.json` are now parsed before any judge
  (`code-parses`), and a failure goes to the repair step with the line and error.
- The builder handed over while the test it had written was failing. Nothing in
  the artifact said so. A judge is now told which of the author's own commands
  last failed, read from the event log.
- The repair spent its first minute guessing where the files were, because the
  integration judge names them without a directory. Its spec now lists the files
  the assembled work changed.
- A read that had failed could not be asked again, and a line range or a directory
  listing read before an edit was answered with the old content. A repeat is now
  refused only while its earlier answer still holds.

## What run 7 showed

The planner asked for a map of the repo before writing two new files. The map split
into maps as wide as itself, and into goals of other types, until it had used more
than half the money. The skill text already forbade this; nothing enforced it.

- A map now splits only into smaller maps, or reads its region itself
  ([ADR-029](../../adrs/ADR-029-comprehension-recursion.md)).
- The same plan gave the builder `package.json`, outside the commission's scope. The
  root would have refused the finished tree for it. A child's writes are now held to
  its parent's scope ([ADR-039](../../adrs/ADR-039-explore-then-emit-is-a-bounded-shape-and-scope-is-load-bearing.md)).

Applied to run 7's recorded plans, the first rule stops the map at its first split and
the second drops `package.json`. Run 6 replays unchanged over all 301 events.

## What run 8 showed

The daemon ran against a throwaway clone with no GitHub remote and no token, so it
could not push. The criteria leaf wrote seven checks without reading a file, and six
cite the `smoke` script the commission declares. The delivery wrote its own iteration
record, catalog row, and log line. Its log conforms and replays event for event, and
its spend, $0.0799, matches what a metering proxy counted between the factory and the
provider.

Because the author cited `smoke` itself, this run does not show that an uncited
operator check binds.

## What run 9 showed

The loop went on after a failed round, and then did the right thing with what it was
told: `test` was red in files it may not touch, so it asked. What it was told was
wrong. The daemon handed its own settings to the repo's scripts, and with
`CORELLIA_MODELS_JSON` set, five of this repo's tests fail. On any other repo the
settings would have done nothing, or changed a program that reads the same names.

- A program of the repo now gets no setting of the factory's (`repoEnv` in
  `src/engine/scrub-env.ts`), and those tests pass under the daemon's environment.
- Replay reported a divergence that was its own. The log keeps no arguments for
  `report_memory`, so the playback accepted a report the engine had refused. All 125
  control-flow events now reproduce.

The red baseline was not set aside, because the commission declared `test`, and a
declared script is part of the work ([ADR-032](../../adrs/ADR-032-acceptance-criteria-verify-on-read.md)).

## What run 10 showed

- The fix from run 9 holds. The repo's own suite ran under the daemon with 3893 tests
  passing; the one failure was the tree's own test, which had the 29 February schedule wrong.
- Test programs the builder wrote that never end were stopped at 30 seconds, and left no
  process behind.
- **A refused model key did not stop the run.** After the proxy's first 402, the factory
  started a repair, assessed the round for 96 seconds, logged three verdicts that no judge
  had given, and opened a third round. Only an org's key stopped a run. Now the operator's
  does too, in the daemon and on a worker: the tree is preserved, no round is judged, and
  the log ends with whose key it is and what to do ([ADR-018](../../adrs/ADR-018-provider-failure-semantics.md)).
  A verdict no judge gave no longer sends work to repair, becomes a golden candidate, or
  counts against a goal type's record.
- The run's log fails one conformance rule, because the last brief had no deadline. Briefs
  that only record a reason now carry one.
- Replay reproduces 286 of 301 control-flow events and stops where the log runs out: the
  second round's children reported no files, and the judge had read them from the
  worktree. It had blamed the engine for that.

## Defects found and fixed

- A split could name judges as children. They saw no work and reported a refusal
  that poisoned the integration. Judges are dropped from a split, and are no
  longer offered to the planner.
- A commission scoped to a gitignored path spent its whole budget on files no
  judge or commit could see. It is refused before the worktree opens.
- A worktree linked only the root install, so a workspace's own dependencies
  were missing and the baseline checks were red.
- A re-decision with relative budget shares halted the loop.
- Running a goal id a second time crashed, which also hit any job requeued after
  its worker died. Each attempt has its own worktree and branch.
- A second run's reaper could delete a tree that had just opened, since a clean
  tree on the current commit looks merged. Live trees hold a git worktree lock.
- The planner's question was dropped when a loop stopped, and a brief that named
  no goal could never be parked.

## What remains

- **No pull request was opened.** These runs had no push target. The loop and
  its commits are proven; the green-PR half of the acceptance hint is not.
- No live run has yet converged after failing a round. Runs 9 and 10 went into their
  second round; one parked there and the other ran out of money.
- [operator-checks-are-optional](../../issues/operator-checks-are-optional.md) and
  [baseline-red-checks](../../issues/baseline-red-checks.md), which these runs
  exposed, are built in [slice 14](14-the-loop-tells-the-truth.md). Each still needs
  a run that shows it.
