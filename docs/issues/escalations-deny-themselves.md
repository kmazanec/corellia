---
type: issue
title: Let escalations reach a person
description: Briefs the engine writes deny themselves at once, high-risk goals have no path to a grant, and a question asked below the root is lost.
tags: [engine, listener, human-gate, decision-brief, daemon]
timestamp: 2026-12-30
status: partially-fixed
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

## Resolution

**2026-12-30: partially-fixed.** A question only a person can answer now parks the
commission, whichever goal asked it, for 24 hours
([ADR-008](../adrs/ADR-008-listener-owns-brief.md) and
[ADR-010](../adrs/ADR-010-risk-gating-policy.md) amendments). That covers authority
gates, the spend ceiling, a finding a judge escalated, and the planner's own question,
which is where a criterion that no round can meet surfaces. A grant lets that
commission touch what it was asked about and nothing more. A refusal, or the deadline,
ends it without another run. The daemon takes its parks up again after a restart, and a
script with nobody to ask is refused at once.

`tests/integration/questions-reach-a-person.test.ts` covers the hint in the daemon and
on the in-memory queue: a commission scoped to `src/auth/` parks, a grant finishes it on
another worker, and ignoring it ends it at the deadline.

Remaining:

- **On the queue, who answered is not recorded.** `Listener.resume` takes a name and the
  daemon's answer route passes one. The queue's `answer` and the job row do not carry it.
- **On the queue, an ignored gate is logged as a bounce.** The job ends `blocked` either
  way. `WorkerLoop` should call `Listener.expire(job.id, now)` in its sweep, which
  records the denial and the original question.
- A live run: commission something under `src/auth/`, and grant it from the console.
