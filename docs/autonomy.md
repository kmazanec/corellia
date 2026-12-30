---
type: plan
title: What would make Corellia run itself
description: A ranked plan for closing the loops that still end at a person or at nothing, grounded in an audit of the design's claims against the code.
tags: [autonomy, self-organization, improvement-loop, calibration, roadmap]
timestamp: 2026-12-30
---

# What would make Corellia run itself

**Corellia runs a tree on its own, learns from it, and sees its pull request
through to a person's verdict. It does not yet act on that verdict, or choose what
to do next.** Inside one tree the control loop is real: evals at every edge,
repair, escalation to a person, spend and time ceilings. Between trees, lessons,
structures, and improvement jobs carry over. What people merge, turn down, or
revert now labels the work that made it, and nothing yet changes its ways by those
labels.

This plan comes from comparing each claim in `DESIGN.md` with the code that would
carry it out. It ranks the gaps by how much else depends on them. Each is filed
as an issue; none is a commitment to build.

## The loops, and where each one stops

"Closed in code" means tests drive the whole loop and no live run has yet.

| Loop | What should happen | Where it stops today |
|---|---|---|
| Outcome | A merged, rejected, or reverted PR labels the work that produced it | Closed in code ([ADR-066](adrs/ADR-066-seeing-a-pull-request-through.md)) |
| Review | A comment or a red check on a PR becomes a commit and an answer | Closed in code ([ADR-066](adrs/ADR-066-seeing-a-pull-request-through.md)) |
| Work | A finding, signal, or backlog item becomes proposed work | At the backlog: findings and GitHub signals wait as proposals ([ADR-055](adrs/ADR-055-listener-channels-and-triage.md)), issues do not |
| Upkeep | Memory, patterns, and calibration are tended on a schedule | At the commands: each works, and a person has to run it |
| Escalation | A question the tree cannot answer reaches a person, and the answer resumes the work | Closed in code |
| Lessons | A goal states what it learned, and a later goal is handed it | Closed in code ([ADR-060](adrs/ADR-060-memory-governance.md)) |
| Structure | A split that keeps working becomes the default shape | Closed in code ([ADR-011](adrs/ADR-011-flywheel-trust-mechanics.md)); a person signs the ones that keep working |
| Improvement | A blocker becomes a fix to the factory, or a lesson kept with its repo | Closed in code ([ADR-056](adrs/ADR-056-improvement-loop-on-the-queue.md)) |

## Ranked by leverage

### 1. Give the factory ground truth

Every later item needs to know which work was good. `DESIGN.md` says the chain
of judges must end outside the system, in merged PRs and human verdicts.

1. **[Learn what happened to each pull request](issues/observe-pr-outcomes.md).**
   Built (ADR-066): a merge, a close, or a revert labels every tree that made the
   pull request, with the reviewer's last words as the reason.
2. **[See the PR through review](issues/follow-pr-through-review.md).** Built
   (ADR-066): review comments, red checks, and conflicts on the factory's own open
   pull requests become bounded revisions on the same branch, until a person can
   merge it.

Both need one live run on a real pull request, for whose checks and comments the
tests have only a stand-in.

### 2. Prove the loops that are closed only in code

These cost a run each, not a feature. Until then each is a claim.

3. **[A question reaches a person and its answer resumes the work](issues/escalations-deny-themselves.md).**
4. **[Plan with fresh repo knowledge in deployment](issues/knowledge-gate-off-in-deployment.md).**
   Built (ADR-065): workers read a repo before they plan and share what they learn.
   A measured comparison with and without it remains.
5. **[Lessons are produced and found again](issues/lessons-never-produced.md).**
6. **[A structure that keeps working is offered](issues/structure-flywheel-barely-turns.md).**
7. **[A failed job improves the factory](issues/improvement-loop-on-the-queue.md).**

One part is still to build: **[resume interrupted work](issues/resume-interrupted-jobs.md)**,
so a deploy does not need a person to recommission what was running.

### 3. Let it organize its own time

8. **[Keep a maintenance schedule](issues/maintenance-schedule.md).** Memory
   consolidation, pattern proposals, knowledge refresh, and golden replay all
   have goal types and no one to start them.
9. **[Propose the next work, ranked](issues/groom-backlog-into-proposals.md).**
    Read the backlog, findings, and outcomes; propose what to do next and why.
    A person still approves: the factory never fills its own queue.

### 4. Let it tune and defend itself

These act on evidence, so they are unsafe before group 1 supplies it.

10. **[Tune tiers and scans from traces](issues/tune-policy-from-traces.md).** A
    type that never fails at `mid` should be tried at `low`, and the change
    should arrive as a reviewed PR with replay results attached.
11. **[Notice when the factory itself is sick](issues/factory-health-monitor.md).**
    Ten trees failing in one way is a factory defect. Stop spending, say so,
    and open one improvement goal rather than ten retries.
12. **[Earn autonomy by track record](issues/earned-autonomy.md).** Widen what a
    goal type may do in a repo only on measured outcomes and one human
    signature, and narrow it automatically.
13. **[Notice a missing kind of work](issues/detect-missing-goal-types.md).**
    Repeated refusals and mismatched types show that the library lacks a type.
    Propose one, through the improvement loop.

### 5. Widen the unit of work

14. **[Run programs that span repositories](issues/cross-repo-programs.md).** One
    intent, several repos, a contract frozen between them, and an ordered merge.

### 6. Open it to people who do not trust each other

15. **[Give each job its own sandbox](issues/isolate-jobs-on-a-worker.md).** A
    repo's scripts run as the worker's user, so orgs that share a worker must
    trust each other. This comes before any public sign-up.
16. **[Run workers on other machines](issues/remote-workers-over-http.md)**, so an
    org can keep its code on its own hardware.

## Order

Do group 1 first: it is what the rest is measured against. Prove group 2
alongside, since each proof is one run. Then group 3. Group 4 waits until PR
outcomes have labelled enough work to trust a trend. Starting with tuning would
optimize toward the factory's own judges, which is the regress the design
forbids. Item 15 waits for nothing if strangers are to use the factory.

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
