---
type: index
title: Issues backlog
description: Catalog of open Corellia issues — ideas, bugs, and future work that is not yet done — with each issue's lifecycle status.
timestamp: 2026-12-30
---

# Issues

Open, **ephemeral** work items: ideas, bugs, future work — not yet done. Unlike
[iterations](../iterations/index.md) and [ADRs](../adrs/index.md), an issue is
meant to be **destroyed** once its work is implemented and proven (turned into
code plus an iteration or ADR, recorded as a line in [the log](../log.md)). An
issue is not a commitment to build; it is a captured intent that the
[`commission`](../../.claude/skills/commission/SKILL.md) front door can pick up,
or that gets folded into an iteration.

Each issue is one OKF `type: issue` file with `kind` (bug | idea | future-work),
`severity` (high | medium | low), `status`, and `tags`.

## Lifecycle

```
open ──► partially-fixed ──► fixed-pending-live-proof ──► (deleted + logged)
```

- **open** — nothing has landed.
- **partially-fixed** — some of it landed; the `## Resolution` section says what
  landed and what remains.
- **fixed-pending-live-proof** — all of it landed and is unit-proven; a live run
  is the remaining proof. The `## Resolution` section names that proof.
- **done** is not a status: a finished issue is deleted, its row removed here,
  and a line added to [docs/log.md](../log.md).

**Whoever lands the work moves the issue, in the same change.** The factory does
it with the brokered `update_issue` tool (and deletes an issue-sourced
commission's issue on delivery). A hand-building agent edits the frontmatter,
the `## Resolution` section, and this catalog row. `npm run lint` fails on drift:
an unknown status, an `open` issue carrying a fix note or a `## Resolution`
section, a non-open issue without one, or a catalog row whose section, kind, or
status disagrees with its file (rules in `src/library/issue-backlog.ts`).

## High severity

| Issue | Kind | Status | Tags |
|---|---|---|---|
| [build-leaf-context-thrash](build-leaf-context-thrash.md) | bug | fixed-pending-live-proof | engine, build, working-memory, eviction, context, scratchpad, read-tool, adr-036, deliver-intent |
| [comprehension-region-wallclock-exhaustion](comprehension-region-wallclock-exhaustion.md) | bug | fixed-pending-live-proof | engine, comprehend, wall-clock, recursion, partial-delivery, deliver-intent |
| [decision-brief-notification-sink](decision-brief-notification-sink.md) | future-work | fixed-pending-live-proof | eventlog, daemon, observability, human-gate, notification |
| [dive-anchor-hallucination-blocks-region](dive-anchor-hallucination-blocks-region.md) | bug | fixed-pending-live-proof | engine, comprehend, knowledge, dive-anchor, verify-on-read, region-facts, deliver-intent, model-quality |
| [escalations-deny-themselves](escalations-deny-themselves.md) | bug | fixed-pending-live-proof | engine, listener, human-gate, decision-brief, daemon |
| [follow-pr-through-review](follow-pr-through-review.md) | future-work | open | listener, github, pull-request, review, autonomous-seam |
| [github-app-identity-and-grants](github-app-identity-and-grants.md) | future-work | fixed-pending-live-proof | operator-console, control-plane, github, github-app, identity, auth, tenancy, orgs, credentials, security, caddy, adr-050, adr-051 |
| [golden-outcome-labels](golden-outcome-labels.md) | bug | fixed-pending-live-proof | engine, eventlog, golden, calibration, judge |
| [greenfield-criteria-grounding](greenfield-criteria-grounding.md) | bug | fixed-pending-live-proof | engine, acceptance-criteria, milestone-loop, greenfield, anchors, explore-economy, deliver-intent |
| [isolate-jobs-on-a-worker](isolate-jobs-on-a-worker.md) | future-work | open | worker, security, tenancy, isolation, deploy, adr-064 |
| [judge-calibration-replay](judge-calibration-replay.md) | future-work | fixed-pending-live-proof | engine, eval, golden, calibration, judge, replay |
| [knowledge-gate-off-in-deployment](knowledge-gate-off-in-deployment.md) | bug | open | daemon, worker, knowledge, comprehend, coverage-gate |
| [lessons-never-produced](lessons-never-produced.md) | bug | fixed-pending-live-proof | engine, memory, lessons, retrieval |
| [milestone-loop-step-7-prove-live](milestone-loop-step-7-prove-live.md) | future-work | partially-fixed | milestone-loop, engine, live-proof |
| [observe-pr-outcomes](observe-pr-outcomes.md) | future-work | open | listener, github, golden, calibration, autonomous-seam, outcomes |
| [operator-console-ui](operator-console-ui.md) | future-work | partially-fixed | ui, operator-console, observability, read-model, daemon, eventlog, harness, front-door |
| [org-model-api-keys](org-model-api-keys.md) | future-work | partially-fixed | operator-console, control-plane, worker, brain, provider, credentials, security, tenancy, orgs |
| [out-of-scope-edit-enforcement](out-of-scope-edit-enforcement.md) | bug | fixed-pending-live-proof | scope-safety, engine, broker |
| [repo-selection-and-on-demand-workers](repo-selection-and-on-demand-workers.md) | future-work | partially-fixed | operator-console, worker, control-plane, repo-selection, repo-registry, github-app, github, security, adr-051 |
| [web-fetch-tool](web-fetch-tool.md) | bug | fixed-pending-live-proof | engine, broker, tool, research, web |
| [worktree-work-invisible-to-artifact-judges](worktree-work-invisible-to-artifact-judges.md) | bug | fixed-pending-live-proof | engine, artifact, worktree, salvage, judge, acceptance, milestone-loop, integrate-merge |

## Medium severity

| Issue | Kind | Status | Tags |
|---|---|---|---|
| [anthropic-direct-provider](anthropic-direct-provider.md) | idea | fixed-pending-live-proof | brain, provider, anthropic, resilience, cost |
| [baseline-red-checks](baseline-red-checks.md) | bug | fixed-pending-live-proof | engine, acceptance-criteria, milestone-loop, declared-scripts |
| [collect-review-manifest](collect-review-manifest.md) | idea | fixed-pending-live-proof | scope-safety, collect, review |
| [critique-ui-capture-tool](critique-ui-capture-tool.md) | future-work | fixed-pending-live-proof | engine, broker, tool, critique-ui, capture, vision |
| [daemon-declared-scripts](daemon-declared-scripts.md) | bug | fixed-pending-live-proof | daemon, acceptance-criteria, declared-scripts, milestone-loop, front-door |
| [deployment-to-live-url](deployment-to-live-url.md) | future-work | partially-fixed | structural, deploy |
| [design-arch-empty-artifact-block](design-arch-empty-artifact-block.md) | bug | fixed-pending-live-proof | engine, brain, design-arch, robustness, partial-delivery |
| [earned-autonomy](earned-autonomy.md) | idea | open | constitution, risk, authority, human-gate, calibration, autonomy |
| [event-log-conformance-check](event-log-conformance-check.md) | idea | fixed-pending-live-proof | eventlog, constitution, eval, replay, projections |
| [external-asset-acquisition](external-asset-acquisition.md) | future-work | fixed-pending-live-proof | structural, asset, tool |
| [factory-authors-iterations](factory-authors-iterations.md) | future-work | fixed-pending-live-proof | factory, iterations, docs, self-hosting |
| [factory-health-monitor](factory-health-monitor.md) | idea | open | listener, observability, circuit-breaker, improvement-loop, autonomy |
| [factory-manages-issues](factory-manages-issues.md) | future-work | fixed-pending-live-proof | factory, issues, library, engine, self-hosting |
| [fleet-compose-deploy](fleet-compose-deploy.md) | future-work | fixed-pending-live-proof | deploy, compose, operator-console, worker, adr-045, adr-051 |
| [frozen-anchor-criteria-guess-identifiers](frozen-anchor-criteria-guess-identifiers.md) | bug | fixed-pending-live-proof | engine, acceptance-criteria, milestone-loop, anchors, author-acceptance-criteria, adr-032 |
| [greenfield-bootstrap](greenfield-bootstrap.md) | future-work | fixed-pending-live-proof | structural, scaffold |
| [groom-backlog-into-proposals](groom-backlog-into-proposals.md) | future-work | open | listener, admission, triage, issues, prioritization |
| [ground-fact-external-knowledge](ground-fact-external-knowledge.md) | future-work | fixed-pending-live-proof | structural, knowledge, grounding |
| [improvement-loop-on-the-queue](improvement-loop-on-the-queue.md) | future-work | partially-fixed | listener, improvement-loop, jobs, worker, adr-027, adr-051 |
| [listener-missing-channels](listener-missing-channels.md) | future-work | fixed-pending-live-proof | listener, daemon, autonomous-seam, admission, knowledge-refresh |
| [live-model-ci-smoke](live-model-ci-smoke.md) | future-work | fixed-pending-live-proof | tests, ci, brain, live-proof, smoke |
| [maintenance-schedule](maintenance-schedule.md) | future-work | open | listener, jobs, scheduler, consolidation, calibration, knowledge-refresh |
| [milestone-loop-step-8-slice-nesting](milestone-loop-step-8-slice-nesting.md) | future-work | open | milestone-loop, engine |
| [observability-pluggable-tracing](observability-pluggable-tracing.md) | idea | fixed-pending-live-proof | observability, eventlog, daemon, cli, tracing, langsmith, otel, dx |
| [operator-checks-are-optional](operator-checks-are-optional.md) | bug | fixed-pending-live-proof | acceptance-criteria, declared-scripts, milestone-loop, commission |
| [partial-delivery-on-blocked-dependency](partial-delivery-on-blocked-dependency.md) | idea | fixed-pending-live-proof | in-run-stall, engine, partial-delivery, collect |
| [pattern-trust-promotion-unwired](pattern-trust-promotion-unwired.md) | bug | fixed-pending-live-proof | engine, flywheel, split-memo, pattern-trust, human-gate |
| [provider-timeout-isomorphic-block](provider-timeout-isomorphic-block.md) | bug | fixed-pending-live-proof | engine, brain, retry, isomorphic-failure, timeout, robustness, step-loop |
| [repair-integration-rung](repair-integration-rung.md) | idea | fixed-pending-live-proof | in-run-stall, engine, integration |
| [resume-interrupted-jobs](resume-interrupted-jobs.md) | future-work | open | worker, jobs, worktree, salvage, deploy |
| [secret-value-diff-gate](secret-value-diff-gate.md) | bug | fixed-pending-live-proof | engine, deterministic-gate, secrets, security |
| [semantic-retrieval-vector-store](semantic-retrieval-vector-store.md) | future-work | fixed-pending-live-proof | library, engine, retrieval, knowledge, embeddings, comprehend |
| [structure-flywheel-barely-turns](structure-flywheel-barely-turns.md) | bug | fixed-pending-live-proof | engine, flywheel, split-memo, terraced-scan, brain |
| [tune-policy-from-traces](tune-policy-from-traces.md) | idea | open | engine, tiers, model-catalog, terraced-scan, calibration, improvement-loop |
| [type-global-memory-layers](type-global-memory-layers.md) | future-work | fixed-pending-live-proof | engine, memory, layers, promote-memory |
| [verify-on-read-checkpoints](verify-on-read-checkpoints.md) | future-work | fixed-pending-live-proof | engine, knowledge, memory, verify-on-read, consistency |

## Low severity

| Issue | Kind | Status | Tags |
|---|---|---|---|
| [bundled-trace-backend](bundled-trace-backend.md) | idea | fixed-pending-live-proof | observability, otlp, compose, deploy, ui |
| [cross-repo-programs](cross-repo-programs.md) | idea | open | engine, structural, multi-repo, contracts, pull-request |
| [descriptive-commit-messages](descriptive-commit-messages.md) | idea | fixed-pending-live-proof | ergonomic, collect, git |
| [detect-missing-goal-types](detect-missing-goal-types.md) | idea | open | library, goal-types, improvement-loop, refusals |
| [duplicate-read-return-cached-value](duplicate-read-return-cached-value.md) | bug | fixed-pending-live-proof | in-run-stall, engine, broker |
| [factory-okf-discipline](factory-okf-discipline.md) | idea | fixed-pending-live-proof | factory, docs, okf, constitution, self-hosting |
| [improvement-envelope-dollar-accounting](improvement-envelope-dollar-accounting.md) | bug | fixed-pending-live-proof | listener, budget, improvement-loop, cost |
| [memory-contradiction-and-consolidation](memory-contradiction-and-consolidation.md) | future-work | fixed-pending-live-proof | engine, memory, governance, consolidation |
| [metered-billing-house-key](metered-billing-house-key.md) | idea | fixed-pending-live-proof | operator-console, control-plane, billing, budgets, tenancy, orgs, cost |
| [remote-workers-over-http](remote-workers-over-http.md) | future-work | open | worker, control-plane, jobs, credentials, security, adr-051 |
| [repl-wire-or-remove](repl-wire-or-remove.md) | idea | fixed-pending-live-proof | daemon, repl, front-door, dead-code |
| [ride-along-items](ride-along-items.md) | future-work | fixed-pending-live-proof | ride-along, future-work, roadmap |
| [roadmap-non-goals](roadmap-non-goals.md) | idea | open | roadmap, non-goals, deferred |
| [tier-band-semantics](tier-band-semantics.md) | idea | fixed-pending-live-proof | brain, model-catalog, tiers, docs, adr-needed |
| [vision-needs-wiring](vision-needs-wiring.md) | bug | fixed-pending-live-proof | brain, model-catalog, vision, critique-ui, judge |
