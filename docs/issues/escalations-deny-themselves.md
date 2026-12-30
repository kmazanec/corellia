---
type: issue
title: Let escalations reach a person
description: Briefs the engine writes deny themselves at once, high-risk goals have no path to a grant, and a question asked below the root is lost.
tags: [engine, listener, human-gate, decision-brief, daemon]
timestamp: 2026-12-30
status: open
kind: bug
severity: high
---

# Let escalations reach a person

## Problem

Three paths that should ask a person fail instead:

- Every brief the engine writes uses `onTimeout: 'deny'`
  (`src/engine/reports.ts`), and the listener's brief handler returns that value
  immediately rather than waiting for the deadline.
- No caller supplies `onGate`, so `src/engine/authority-gate.ts` always denies a
  gated goal. Risk is matched by substring, so a scope containing `key` or
  `auth` is refused outright.
- A brief raised by a child records the child's id, while the listener looks for
  parks by root id.

## Shape

- Park a tree on a question that matters: a risk gate, a spend ceiling, a
  criterion it cannot meet. Keep `deny` for questions whose safe answer is no.
- Honour `deadlineMs`: answer with the timeout value when the time is up.
- Supply `onGate` from the job's queue, so a console or CLI answer can grant one
  named goal once. A grant is an event with the person's identity.
- Match a park to its root through the tree, not by id equality.

## Acceptance hint

A commission scoped to `src/auth/` parks with a question, and granting it from
the console lets the tree continue. Ignoring it denies at the deadline.
