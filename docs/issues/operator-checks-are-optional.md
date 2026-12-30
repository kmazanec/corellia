---
type: issue
title: Make the operator's own checks binding
description: A commission can declare its own acceptance scripts, but the tree chooses which to cite, so it can deliver against a weaker check than the one it was handed.
tags: [acceptance-criteria, declared-scripts, milestone-loop, commission]
timestamp: 2026-12-30
status: open
kind: bug
severity: medium
---

# Make the operator's own checks binding

## Problem

A commission's `declaredScripts` are the commissioner's done-condition: they
live outside the scope, so the tree cannot edit them. The tree *may* cite them
as criteria. In the live word-count run the criteria author cited `test` and
left out `smoke`, the only script that exercises the CLI. The result happened to
pass `smoke` too, and nothing in the run would have noticed if it had not.

## Proposed direction

Add each script the commission itself declares to the frozen criteria, whether
or not the author cited it. Scripts from the daemon's defaults stay optional.
A commission that wants to offer a script without binding it can say so.

## Acceptance hint

A commission declaring `smoke` cannot deliver while `smoke` fails, even when the
authored criteria never mention it.
