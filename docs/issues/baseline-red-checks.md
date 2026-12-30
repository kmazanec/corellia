---
type: issue
title: Charge a tree only for what it broke
description: A declared script that already fails on the base commit becomes a criterion the tree cannot meet, and the loop spends its budget trying.
tags: [engine, acceptance-criteria, milestone-loop, declared-scripts]
timestamp: 2026-12-30
status: fixed-pending-live-proof
kind: bug
severity: medium
---

# Charge a tree only for what it broke

## Problem

In a live run the `test` and `typecheck` criteria were red before the tree
wrote a line, because the checkout lacked a workspace's dependencies. The
milestone loop re-planned around failures it had not caused, then blocked.

## Shape

- Run each declared script that a criterion names once on the base commit,
  before the first round, and record the result.
- When a script is red at the base, compare failures rather than exit codes
  where the runner reports them; otherwise mark the criterion as unprovable and
  tell the person who commissioned it.
- When repairing the script is the point of the commission, the red baseline is
  the expected starting state and stays a criterion.

## Acceptance hint

On a repo whose `test` script is already red, an unrelated commission delivers
with a note naming the standing failure, and a commission to fix that script
still has to turn it green.

## Resolution

**2026-12-30: fixed-pending-live-proof.** When a script criterion is red, the script
runs once on the commit the tree started from and the failures are compared
([ADR-032 amendment](../adrs/ADR-032-acceptance-criteria-verify-on-read.md)). The same
failures as before are set aside and named in the report, the judge's input, and the
delivery commit. A new failure is the tree's own. Outputs that cannot be compared leave
the criterion unmet and say why. A script the commission declares, or asks to have
pass, always counts.

The base run happens when a criterion is first red, not before round 0 as proposed, so
a healthy repo does not pay for it.

`tests/integration/standing-failures.test.ts` covers both halves of the hint, plus a
tree that breaks a second test in a suite that was already red.

Live proof: an unrelated commission on a repo whose `test` is red delivers with the note.
