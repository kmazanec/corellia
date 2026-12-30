/**
 * The event log: the substrate under everything. Every receive, decide, split,
 * spawn, eval verdict, escalation, gate, block, memory write, and emission is an
 * event in one append-only log. Every other view of the factory — memory,
 * metrics, the human surfaces, replay — is a projection of this log.
 */

import type { Budget, MemoryPointer, Tier, Goal, Usage } from './goal.js';
import type { ChildPlan, Decision, DecisionBrief } from './decision.js';
import type { Report } from './report.js';
import type { Verdict } from './verdict.js';
import type { RiskClass } from './risk.js';
import type { KnowledgeArtifact, KnowledgeCategory, RegionFacts } from './knowledge.js';
import type { AcquiredAsset, ExternalFact } from './external-fact.js';
import type { Proposal, ProposalDecision } from './proposal.js';
import type { ItemOutcome, PrConclusion, PrStanding } from './pull-request.js';
import type { ChangeDiff, ReviewManifest } from './review.js';

/** A process that takes up the parks it left when it starts again. */
export type ParkHolder = 'daemon';

/**
 * One thing that happened in the factory. A discriminated union on `type`; every
 * member carries `at` (wall-clock ms) and the `goalId` it concerns, so the log is
 * queryable by goal and by event type without parsing payloads.
 */
export type FactoryEvent =
  /** A goal entered a node and the recursive operation began on it. */
  | { type: 'goal-received'; at: number; goalId: string; goal: Goal }
  /**
   * The split gate's coverage pre-check ran: do we have enough to decompose?
   * What is `missing` is learned before the split's own work starts, except what
   * is also `skipped`: the tree cannot afford it, so the work goes on without.
   */
  | { type: 'gate-checked'; at: number; goalId: string; ok: boolean; missing: string[]; skipped?: string[] }
  /** The node decided: satisfy, split, or block. */
  | { type: 'decided'; at: number; goalId: string; decision: Decision; usage?: Usage }
  /** A child harness was spawned on a sub-goal, with its hard dependencies. */
  | { type: 'child-spawned'; at: number; goalId: string; childId: string; childType: string; dependsOn: string[] }
  /** The deterministic gate ran (compile, lint, types, impacted tests, scope, secret scan). */
  | { type: 'deterministic-checked'; at: number; goalId: string; verdict: Verdict }
  /**
   * A judge rendered a verdict at the parent's integrate edge, at a given tier.
   * `proposal` is the split a failing split verdict sent back. The log holds it
   * nowhere else: `decided` carries only the split that was accepted.
   */
  | { type: 'judge-verdict'; at: number; goalId: string; judgeType: string; verdict: Verdict; tier: Tier; usage?: Usage; proposal?: ChildPlan[] }
  /** A cheap fixer applied the judge's prescriptions — the repair rung. */
  | { type: 'repair-applied'; at: number; goalId: string; prescriptions: string[]; usage?: Usage }
  /** The control loop escalated to a higher model tier, carrying the failed attempt. */
  | { type: 'tier-escalated'; at: number; goalId: string; from: Tier; to: Tier }
  /** A human was asked via a decision brief, and how it resolved. */
  | { type: 'blocked'; at: number; goalId: string; brief: DecisionBrief; resolution: 'deny' | 'park' | 'bounce' | 'answered' }
  /** A memory was written to the store through the governed write path. */
  | { type: 'memory-written'; at: number; goalId: string; pointer: MemoryPointer }
  /** A memory actually used was reinforced with the goal's outcome — the decay signal. */
  | { type: 'memory-reinforced'; at: number; goalId: string; memoryId: string; outcome: 'success' | 'failure' }
  /** The goal emitted its typed report upward. */
  | { type: 'emitted'; at: number; goalId: string; report: Report }
  /**
   * A budget dimension ran out — an event, never a hang; it summons the human.
   * `comprehension` is not a goal's own: it is the share of the tree's ceiling
   * that may go on learning about the repo.
   */
  | { type: 'budget-exhausted'; at: number; goalId: string; dimension: keyof Budget | 'comprehension' }
  /** A goal's instance risk was classified before fan-out, against its touched scope. */
  | { type: 'risk-classified'; at: number; goalId: string; risk: RiskClass }
  /** The authority gate resolved for a gated goal: the human granted or denied. */
  | { type: 'gate-decision'; at: number; goalId: string; resolution: 'granted' | 'denied' }
  /**
   * A goal was parked on a brief, holding for an answer up to a TTL. `heldBy` is
   * the process that takes the park up again after a restart; absent when whoever
   * ran the tree keeps the park somewhere of its own, as the job queue does.
   */
  | { type: 'parked'; at: number; goalId: string; brief: DecisionBrief; ttlMs: number; heldBy?: ParkHolder }
  /** A parked goal resumed when its question was answered. `by` is who answered, when that is known. */
  | { type: 'resumed'; at: number; goalId: string; answer: string; by?: string }
  /**
   * The split-memo flywheel was consulted for a goal shape. `pattern` is the key of
   * the memo that was offered, so a tree can be traced to the signature behind it.
   */
  | { type: 'pattern-consulted'; at: number; goalId: string; shape: string; status: 'none' | 'provisional' | 'trusted'; pattern?: string }
  /** A finished tree was counted for the split it used; `shape` is the memo's key. */
  | { type: 'pattern-recorded'; at: number; goalId: string; shape: string; outcome: 'success' | 'failure' }
  /** A human-signoff changed a split memo's trust plane; replayable authority-gap ceremony. */
  | { type: 'pattern-trust-signed'; at: number; goalId: string; shape: string; from: 'provisional' | 'trusted'; to: 'provisional' | 'trusted'; signer: string; rationale: string }
  /**
   * The broker mediated a tool call: it ran, or it was refused with a reason.
   * `args` is a bounded, structured summary of the salient call arguments (path,
   * pattern, target, offset, …) for observability — never the bulk payload, which
   * is reduced to a length attribute (e.g. `content_len`). `usage` is what the
   * tool itself spent with a provider, for the few tools that call one.
   */
  | { type: 'tool-call'; at: number; goalId: string; tool: string; callId: string; outcome: 'ran' | 'refused'; reason?: string; args?: Record<string, string | number>; usage?: Usage }
  /** One step of the engine-owned tool loop resolved to tool calls or an artifact. */
  | { type: 'step'; at: number; goalId: string; index: number; outputKind: 'tool-calls' | 'artifact'; usage?: Usage }
  /** A repo-declared script ran in the tree's sandbox; output retained by ref. */
  | { type: 'script-ran'; at: number; goalId: string; command: string; exitStatus: number | null; durationMs: number; outputRef: string }
  /** A declared runtime/visual capture ran in the tree's sandbox (ADR-042); ok is the deterministic floor. */
  | { type: 'capture-ran'; at: number; goalId: string; captureName: string; kind: string; ok: boolean; durationMs: number; outputRef?: string }
  /** A per-tree worktree was created for sandboxed execution. */
  | { type: 'worktree-created'; at: number; goalId: string; treeId: string; branch: string; path: string }
  /** A tree's worktree was collected — its commits folded back — and torn down. */
  | { type: 'worktree-collected'; at: number; goalId: string; treeId: string; branch: string; commits: string[] }
  /** A tree's worktree was preserved (not torn down) for the stated reason. */
  | { type: 'worktree-preserved'; at: number; goalId: string; treeId: string; branch: string; path: string; reason: string }
  /**
   * A stale tree worktree was reaped (removed) by the maintenance reaper (D4).
   * `goalId` is the synthetic maintenance actor 'worktree-reaper' — the reaper
   * works from `git worktree list`, not a live goal. `branch` is absent when the
   * worktree had no branch checked out.
   */
  | { type: 'worktree-reaped'; at: number; goalId: string; path: string; branch?: string; reason: string }
  /**
   * The full set of files a collected tree touched vs its declared scope (C1).
   * Emitted at collection so a reviewer sees every changed path and its
   * in/out-of-scope marker in the report, without reading `git show`.
   */
  | { type: 'files-touched'; at: number; goalId: string; scope: string[]; files: { path: string; inScope: boolean }[] }
  /**
   * Work under `goalId` left worktree changes outside its declared scope (C1).
   * `source` names where it was caught: `run_command` — the goal's own shell
   * call changed these paths (the file tools refuse such writes, a shell cannot);
   * `round-commit` — a milestone round's commit found them and committed only
   * the in-scope work, leaving `paths` uncommitted. Surfaced, not reverted:
   * siblings share the worktree, so a revert could destroy their work.
   */
  | { type: 'scope-escaped'; at: number; goalId: string; source: 'run_command' | 'round-commit'; scope: string[]; paths: string[] }
  /**
   * A root elected a ship-what's-green partial delivery (issue A5): it collected
   * the green subtree and opened the PR path while enumerating the child modules
   * that blocked producing nothing. `blockedModules` is the surfaced remainder.
   */
  | { type: 'partial-delivered'; at: number; goalId: string; blockedModules: { goalId: string; title: string; blocker: string }[] }
  /** A produce call completed, carrying its provider-reported usage. */
  | { type: 'produced'; at: number; goalId: string; usage: Usage }
  /** Measured tree spend reached the dollar ceiling — the tree halts. */
  | { type: 'ceiling-reached'; at: number; goalId: string; spentUsd: number; ceilingUsd: number }
  /** A bounded transport retry fired on a provider failure (not attempt-consuming). */
  | { type: 'transport-retry'; at: number; goalId: string; detail: string }
  /** A single corrective re-prompt fired on malformed model output. */
  | { type: 'malformation-reprompt'; at: number; goalId: string; detail: string }
  /** Raw tool reads were compressed to bound a leaf's working memory (ADR-036). */
  | { type: 'context-evicted'; at: number; goalId: string; detail: string }
  /**
   * A dependency blocked but produced a usable partial artifact, so the dependent
   * proceeds on that partial knowledge instead of cascade-blocking (ADR-037).
   * The dependency's blocker is carried forward as a finding, not a hard gate.
   */
  | { type: 'dependency-degraded'; at: number; goalId: string; dependency: string; blocker: string }
  /** A knowledge artifact was produced and appended — project memory's write path (ADR-019). */
  | { type: 'knowledge-written'; at: number; goalId: string; artifact: KnowledgeArtifact }
  /** A deep-dive's anchored region facts were appended — keeps dive output evented (ADR-003/ADR-019). */
  | { type: 'knowledge-facts-written'; at: number; goalId: string; facts: RegionFacts }
  /**
   * A consumer ran the checkpoint freshness check on an artifact (verify-on-read,
   * ADR-019). `checkpoint` names which of the three consistency checkpoints fired
   * (DESIGN "checkpoint consistency"): decide, split, or integrate. Absent on
   * pre-checkpoint-labelled events, which read as split (the original wiring).
   */
  | { type: 'knowledge-checked'; at: number; goalId: string; repoRoot: string; repo?: string; category: KnowledgeCategory; sha: string; outcome: 'fresh' | 'stale-validated' | 'invalid'; checkpoint?: 'decide' | 'split' | 'integrate' }
  /**
   * A judge verdict on a real (non-scripted) run was captured as a golden-set
   * candidate (ADR-024): the `goldenCandidates` projection collects these per
   * judge-type for later human curation. References the judged context by digest
   * — the artifact and rubric are not duplicated into the log. Outcome labels
   * arrive later from exogenous signals (the operator's merge/rejection); capture
   * here is provenance, not promotion.
   */
  | { type: 'golden-candidate'; at: number; goalId: string; judgeType: string; artifactDigest: string; rubricDigest: string; verdictPass: boolean; tier: Tier; model?: string }
  /**
   * An exogenous ground-truth outcome attached to a captured golden candidate
   * (golden-outcome-labels): the operator's merge/rejection of the eventual PR,
   * or a human verdict confirming/refuting a judged criterion. `goalId` is the
   * goal the outcome is about, usually a tree's root; it covers every
   * `golden-candidate` recorded in that goal's subtree, so the `goldenCandidates`
   * projection can report labeled pairs ready for curation.
   *
   * Labels are exogenous BY CONSTRUCTION — never produced by any eval. This is
   * the justification regress terminating outside the system (DESIGN.md): the
   * label is the ground truth a judge is later calibrated against, never another
   * judge's opinion. `source` records who/what delivered it (an operator, a
   * PR-merge listener); `note` is optional free context.
   */
  | { type: 'golden-label'; at: number; goalId: string; outcome: 'merged' | 'rejected' | 'confirmed' | 'refuted'; source: string; note?: string }
  /** A granted leaf pushed its tree's branch to the bound repo's origin (ADR-025). */
  | { type: 'branch-pushed'; at: number; goalId: string; treeId: string; branch: string; remote: string; /** The commit that was pushed. */ sha?: string }
  /** A granted leaf opened exactly one PR for its tree's branch; carries the URL (ADR-025). */
  | { type: 'pr-opened'; at: number; goalId: string; treeId: string; branch: string; url: string }
  /** A pull request the factory opened now stands differently with it (ADR-066). `goalId` is the job that opened it, here and in the next three. */
  | { type: 'pr-standing-changed'; at: number; goalId: string; url: string; standing: PrStanding; reason: string; /** The branch's head when this was seen. */ headSha: string }
  /**
   * A revision of the pull request was queued, as `jobId`. `items` are the ids of
   * what it was given, and `round` counts the revisions of this pull request from 1.
   */
  | { type: 'pr-revision-queued'; at: number; goalId: string; url: string; jobId: string; round: number; items: string[]; headSha: string }
  /**
   * A person told the factory to leave the pull request alone, or to go on with it.
   * Going on starts the count of revisions again, and may add dollars to what is left.
   */
  | { type: 'pr-directed'; at: number; goalId: string; url: string; action: 'stop' | 'resume'; by: string; allowUsd?: number }
  /** The pull request was merged, closed unmerged, or reverted after its merge. `reason` is what a reviewer wrote: data, never instruction. */
  | { type: 'pr-concluded'; at: number; goalId: string; url: string; conclusion: PrConclusion; by?: string; sha?: string; reason?: string }
  /** A revision answered one item. `replyId` is GitHub's id of the comment it left, when it left one. */
  | { type: 'review-item-answered'; at: number; goalId: string; url: string; item: string; outcome: ItemOutcome; text: string; sha?: string; replyId?: number }
  /** A completed run's blocker was routed to an improve-factory commission (ADR-027). */
  | { type: 'blocker-routed'; at: number; goalId: string; blocker: string; commissionId: string }
  /**
   * A milestone round began (ADR-031): which round, the tree spend so far, and
   * the round's wall-clock slice. The honest per-round log of the iterating loop.
   */
  | { type: 'round-started'; at: number; goalId: string; round: number; spentUsd: number; roundWallClockMs: number }
  /**
   * A milestone round was assessed against the frozen acceptance criteria
   * (ADR-031/032). Carries the deterministic `passingCount` / `criteriaTotal`,
   * the `judge-acceptance` verdict, the halt decision, and a diff DIGEST
   * (pointers, not bodies — MemoryView-consistent, memory.ts:15-22).
   */
  | { type: 'round-assessed'; at: number; goalId: string; round: number;
      passingCount: number; criteriaTotal: number; judgeVerdict: Verdict;
      outcome: 'done' | 'continue' | 'halt-no-progress' | 'halt-max-rounds' | 'halt-ceiling' | 'halt-deadline';
      diffDigest: string[] }
  /**
   * A frozen criterion's stale file anchor was moved to the string the
   * implementation actually uses. The claim stays frozen; only the probe moves.
   */
  | { type: 'criterion-amended'; at: number; goalId: string; criterionId: string; from: string; to: string; evidence: string }
  /**
   * A revision no longer holds the pull request to one of the first delivery's
   * criteria, because a reviewer's comment, `item`, overrules it (ADR-066).
   */
  | { type: 'criterion-overruled'; at: number; goalId: string; criterionId: string; claim: string; item: string }
  /** What a collected tree changed, summarized for review without raw diff lines. */
  | { type: 'review-manifest'; at: number; goalId: string; treeId: string; manifest: ReviewManifest }
  /**
   * The lines a tree changed, bounded and with credentials withheld, recorded when
   * its run ends, whether its worktree is then collected or preserved.
   */
  | { type: 'diff-recorded'; at: number; goalId: string; treeId: string; diff: ChangeDiff }
  /** An external file was fetched from an allow-listed host and vendored into the worktree. */
  | { type: 'asset-acquired'; at: number; goalId: string; asset: AcquiredAsset }
  /** A load-bearing external value was looked up and recorded with its cited source. */
  | { type: 'fact-grounded'; at: number; goalId: string; fact: ExternalFact }
  /**
   * A recorded fact older than its freshness window was checked against its
   * source again. `unchanged`: the source has the same digest; `still-cited`: the
   * page changed but still contains the excerpt; `changed`: the excerpt is gone,
   * so the fact is no longer usable; `unreachable`: the source could not be read.
   */
  | { type: 'fact-checked'; at: number; goalId: string; factId: string; outcome: 'unchanged' | 'still-cited' | 'changed' | 'unreachable'; detail: string }
  /**
   * A candidate memory contradicted one already in its namespace. `superseded`:
   * the candidate replaced it; `kept-existing`: the candidate was dropped;
   * `escalated`: neither could be preferred, so the candidate is held out of
   * retrieval until a human resolves it. `decidedBy` names that human; absent
   * means policy settled it.
   */
  | { type: 'memory-conflict'; at: number; goalId: string; candidate: MemoryPointer; existingId: string; resolution: 'superseded' | 'kept-existing' | 'escalated'; reason: string; decidedBy?: string }
  /** A memory left the retrievable set. The projection forgets; the log remembers. */
  | { type: 'memory-evicted'; at: number; goalId: string; memoryId: string; reason: 'contradicted' | 'consolidated' | 'decayed'; supersededBy?: string }
  /** A non-commissioned root goal was filed for triage (DESIGN.md "Admission"). `reason` is why triage held it. */
  | { type: 'proposal-filed'; at: number; goalId: string; proposal: Proposal; reason?: string }
  /**
   * New evidence about work that is already proposed. `proposal` replaces the open
   * one and keeps its id; whoever read the earlier version has to read it again.
   */
  | { type: 'proposal-updated'; at: number; goalId: string; proposal: Proposal; reason: string }
  /**
   * A proposal was decided. `by` is a GitHub login, or the factory itself under
   * {@link TRIAGE_ACTOR}. `jobId` is the root it became, when approved.
   */
  | { type: 'proposal-decided'; at: number; goalId: string; proposalId: string; decision: ProposalDecision; by: string; reason?: string; jobId?: string }
  /** An external system delivered a signal to the front door. */
  | { type: 'signal-received'; at: number; goalId: string; channel: string; signalId: string; summary: string }
  /**
   * A merge landed on a watched repo's default branch. `categories` are the
   * already-built knowledge artifacts whose drift signals the changed paths fired.
   */
  | { type: 'merge-observed'; at: number; goalId: string; repo: string; sha: string; paths: string[]; categories: KnowledgeCategory[] }
  /** A repo entered or left the set the factory works on. */
  | { type: 'repo-status-changed'; at: number; goalId: string; repo: string; status: 'enabled' | 'disabled' | 'revoked'; actor: string };

/**
 * The append-only event store. The append is the serialization point — the
 * precondition for contradiction-check-on-write — and the source every read
 * model projects from.
 */
export interface EventStore {
  /** Append one event to the log. The only mutation the store admits. */
  append(e: FactoryEvent): Promise<void>;
  /**
   * Read events back, optionally filtered by the goal they concern and/or their
   * discriminant. With no filter, returns the whole log in append order.
   */
  list(filter?: { goalId?: string; type?: FactoryEvent['type'] }): Promise<FactoryEvent[]>;
}

/**
 * A best-effort observer of the event stream, fanned out to *after* the store
 * has durably appended an event. The seam that lets the log reach an external
 * tracing backend (LangSmith, OTLP, …) without touching the store's durability
 * or the dependency-free core (ADR-001, ADR-003): sinks are additive and live
 * only in optional adapter modules wired at the daemon.
 *
 * `emit` must never throw into the store — a sink failure is caught and dropped
 * by the fan-out so observability can never break the factory's durability.
 */
export interface EventSink {
  /** Observe one event that was just persisted. Best-effort; must not throw. */
  emit(event: FactoryEvent): void;
  /** Flush any buffered output before shutdown. Optional. */
  flush?(): Promise<void>;
}
