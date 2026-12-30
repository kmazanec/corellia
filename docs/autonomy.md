---
type: plan
title: What would make Corellia run itself
description: A ranked plan for closing the loops that still end at a person or at nothing, grounded in an audit of the design's claims against the code.
tags: [autonomy, self-organization, improvement-loop, calibration, roadmap]
timestamp: 2026-12-30
---

# What would make Corellia run itself

**Corellia already runs a tree on its own. It does not yet learn from the tree,
or choose the next one.** Inside one tree the control loop is real: evals at
every edge, repair, escalation, honest blocking, spend and time ceilings.
Between trees almost nothing is connected. The factory opens a pull request and
never hears what happened to it, so nothing downstream can improve.

The design already asks for most of what is missing. This plan comes from
comparing each claim in `DESIGN.md` with the code that would carry it out. It
ranks the gaps by how much else depends on them. Each item is filed as an issue;
none is a commitment to build.

## The loops, and where each one stops

| Loop | What should happen | Where it stops today |
|---|---|---|
| Outcome | A merged, rejected, or reverted PR labels the work that produced it | At opening the PR |
| Lessons | A child reports a lesson, its parent promotes it, a later goal is handed it | At the report: every report says `lessons: []` |
| Structure | A split that keeps working becomes the default shape | Closed in code: a split that delivered is shown to the next goal of its shape, and a person signs the ones that keep working. Not yet seen live |
| Improvement | A blocker becomes a fix to the factory itself | At admission, and the job would lack the tools it needs |
| Work | A finding, signal, or backlog item becomes proposed work | At the backlog: findings and GitHub signals wait as proposals ([ADR-055](adrs/ADR-055-listener-channels-and-triage.md)), issues do not |
| Escalation | A question the tree cannot answer reaches a person | At the brief: it denies itself in the same instant |

## Ranked by leverage

### 1. Give the factory ground truth

Every later item needs to know which work was good. `DESIGN.md` says the chain
of judges must end outside the system, in merged PRs and human verdicts.

1. **[Learn what happened to each pull request](issues/observe-pr-outcomes.md).**
   Record review verdicts, requested changes, failing checks, closes, and
   reverts, and label the whole tree that produced the work. The merge channel
   (`merge-observed`) is the first piece.
2. **[See the PR through review](issues/follow-pr-through-review.md).** Answer
   review comments and red checks on the factory's own open PRs as bounded
   follow-up goals. This is where a person feels the difference most: a
   delivered intent becomes a merged one without a second commission.

### 2. Repair the loops that look finished

These are cheaper than new features, and the documents already claim they work.

3. **[Let escalations reach a person](issues/escalations-deny-themselves.md).**
   Autonomy means asking when it matters. Today the factory fails instead.
4. **[Plan with fresh repo knowledge in deployment](issues/knowledge-gate-off-in-deployment.md).**
   Built (ADR-065): workers read a repo before they plan and share what they learn.
   A measured comparison with and without it remains.
5. **[Produce lessons, and find them again](issues/lessons-never-produced.md).**
   Memory has a store, a promotion loop, decay, and layers, but no input.
6. **[Turn the structure flywheel](issues/structure-flywheel-barely-turns.md).**
   Built, awaiting live proof: matching reads structure instead of titles, only a
   delivered tree speaks for its split, and `corellia patterns` shows a person what
   is ready to sign.
7. **[Charge a tree only for what it broke](issues/baseline-red-checks.md).** A
   script that was already failing cannot be a criterion the tree must fix.
8. **[Resume interrupted work](issues/resume-interrupted-jobs.md).** A deploy
   should not need a person to recommission what was running.

### 3. Let it organize its own time

9. **[Keep a maintenance schedule](issues/maintenance-schedule.md).** Memory
   consolidation, pattern proposals, knowledge refresh, and golden replay all
   have goal types and no one to start them.
10. **[Propose the next work, ranked](issues/groom-backlog-into-proposals.md).**
    Read the backlog, findings, and outcomes; propose what to do next and why.
    A person still approves: the factory never fills its own queue.

### 4. Let it tune and defend itself

These act on evidence, so they are unsafe before group 1 supplies it.

11. **[Tune tiers and scans from traces](issues/tune-policy-from-traces.md).** A
    type that never fails at `mid` should be tried at `low`, and the change
    should arrive as a reviewed PR with replay results attached.
12. **[Notice when the factory itself is sick](issues/factory-health-monitor.md).**
    Ten trees failing in one way is a factory defect. Stop spending, say so,
    and open one improvement goal rather than ten retries.
13. **[Earn autonomy by track record](issues/earned-autonomy.md).** Widen what a
    goal type may do in a repo only on measured outcomes and one human
    signature, and narrow it automatically.
14. **[Notice a missing kind of work](issues/detect-missing-goal-types.md).**
    Repeated refusals and mismatched types show that the library lacks a type.
    Propose one, through the improvement loop.

### 5. Widen the unit of work

15. **[Run programs that span repositories](issues/cross-repo-programs.md).** One
    intent, several repos, a contract frozen between them, and an ordered merge.

## Order

Do group 1 first, with items 3 and 4 alongside. Then 5 to 8, then group 3.
Group 4 waits until PR outcomes have labelled enough work to trust a trend.
Starting with tuning would optimize toward the factory's own judges, which is
the regress the design forbids.

## What stays human

Autonomy here never means removing these. The constitution lint already refuses
any goal type that could merge, approve, deploy, or spend.

- **Merging.** No goal type may merge to a product repo.
- **Approving its own queue.** The factory proposes work; a person admits it.
- **Approving itself.** Prompts, skills, types, and evals change by reviewed PR.
- **Restructuring the factory.** The improvement loop refines within the
  architecture. A change to the architecture is a design decision.
- **Trusting a structure.** A pattern becomes the default on one signature.

## Considered and set aside

- **A manager agent that supervises the others.** The recursion already gives
  every node a parent that verifies it. A second hierarchy would split authority.
- **Agents that message each other.** Coordination runs through shared,
  checkpointed state. Messages would add a channel no replay could bind.
- **Self-set goals from the model's own judgment.** Proposals must cite a
  finding, a signal, or a backlog item, so a person can check the reason.
