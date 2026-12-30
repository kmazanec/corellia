/**
 * The Brief contract: the frozen front-door surface.
 *
 * Before iteration 06 the commission shape and the parked-brief shape were
 * conventions living inside `src/listener/listener.ts`. ADR-026 freezes them as
 * a contract so the daemon, the REPL, the improvement loop, and the assembly
 * all consume one set of types — there is no second source of truth.
 *
 * `CommissionInput` is moved here verbatim from the listener (no fields added in
 * the move — ADR-026). The daemon-facing status and standing-envelope shapes are
 * new with the hosted front door.
 */

import type { Budget, Intent } from './goal.js';
import type { DeclaredScripts } from '../library/script-runner.js';
import type { DeclaredCaptures } from './capture.js';
import type { ExternalNeeds } from './external-needs.js';

// ── The commission ────────────────────────────────────────────────────────────

/**
 * A single commission handed to the front door. Moved verbatim from the listener
 * (ADR-026): the listener and the daemon both consume this one shape.
 */
export interface CommissionInput {
  /** Stable identifier for this intent, used to park, resume, and sweep it. */
  id: string;
  /** Human-readable one-liner. */
  title: string;
  /** The typed spec to hand to the root goal. */
  spec: unknown;
  /**
   * Scope prefixes this intent owns. Admission checks prefix-overlap: a new
   * intent that overlaps a running reservation queues until the conflict clears.
   */
  scope: string[];
  budget: Budget;
  /**
   * The root goal's type when it is not `deliver-intent`. Set only by the
   * factory: `improve-factory` on the improvement work it commissions from
   * itself (ADR-027), `map-repo` on a refresh of knowledge a merge outdated
   * (ADR-055), `revise-pr` on a revision of its own pull request (ADR-066). The
   * front doors refuse it from a caller.
   */
  rootType?: 'improve-factory' | 'map-repo' | 'revise-pr';
  /** Judge-strictness dial; defaults to 'production'. */
  intent?: Intent;
  /**
   * Per-commission dollar ceiling for the whole tree. When set, the front door
   * threads it onto the root goal's {@link Goal.spendCeilingUsd}; when absent the
   * engine applies its learning-phase default ($15). Unlike {@link Budget} it is
   * never subdivided — it bounds the tree, not a single goal. Added after the
   * ADR-026 freeze: the commission artifact already declared an intended ceiling
   * (`commissions/<id>.ts` `ceilingUsd`) that previously had no path to the goal.
   */
  spendCeilingUsd?: number;
  /**
   * The scripts this commission declares (ADR-016): the names its tree's
   * `{ script }` acceptance criteria may cite and `run_script` may run. They
   * ride the root goal and are layered over the engine's default set for this
   * tree only. Each one must pass before the tree can deliver, cited or not,
   * unless {@link optionalChecks} names it. At admission the listener verifies
   * every node-file entry point exists on disk; a missing entry bounces at
   * receive with zero subtree spend.
   */
  declaredScripts?: DeclaredScripts;
  /**
   * The captures this commission declares (ADR-042), layered over the engine's
   * defaults like {@link declaredScripts}. Each capture's start/render script
   * must be a declared script name. A declared capture is binding like a
   * declared script; the script that starts or renders it is not.
   */
  declaredCaptures?: DeclaredCaptures;
  /**
   * Declared scripts and captures to offer without binding: the tree may cite
   * them, and delivers without them if it does not.
   */
  optionalChecks?: string[];
  /**
   * What the product needs from outside the repo (ADR-058): the hosts files may
   * be downloaded from, the files to vendor, and the facts to look up and cite.
   * Each declared file and fact is checked every round alongside the acceptance
   * criteria.
   */
  external?: ExternalNeeds;
  /** The repo root used for the declared-scripts capability check. */
  repoRoot?: string;
  /**
   * The target is an empty directory (or a repo with no commits): give it a
   * first commit before the tree opens. Opt-in and never inferred, and refused
   * when the target is missing, has files in it, or is inside another repo.
   * Declared scripts need not exist at admission, because the tree creates them.
   */
  greenfield?: boolean;
}

// ── Front-door status ──────────────────────────────────────────────────────────

/**
 * A parked brief as the front door reports it: the intent waiting on an answer,
 * the question it is parked on, and the wall-clock deadline at which tick() will
 * sweep it. The internal `Parked` record in the listener carries more (the full
 * input); this is the externally-visible projection.
 */
export interface ParkedBrief {
  intentId: string;
  question: string;
  deadline: number;
}

/** The `GET /status` payload: what the front door is doing right now. */
export interface FrontDoorStatus {
  /** Intent ids with a live reservation (running now). */
  running: string[];
  /** Intent ids admitted but waiting on a scope conflict to clear. */
  queued: string[];
  /** Intents parked on a brief, awaiting an answer or TTL sweep. */
  parked: ParkedBrief[];
  /**
   * Improvement commission ids parked on exhausted envelope or non-empty
   * product queue (ADR-027). Visible here so operators can see when the
   * improvement loop is backed up waiting for headroom or product idle.
   */
  parkedImprovement?: string[];
  /**
   * The improvement loop's USD standing envelope: dollars consumed, the total
   * allowance, and dollars remaining (ADR-027). Present only when an envelope is
   * configured, so operators can see how close the window is to deferring the
   * next improvement root. Absent when the improvement loop is disabled.
   */
  improvementEnvelope?: { consumedUsd: number; allowanceUsd: number; remainingUsd: number };
}

// ── The standing envelope ──────────────────────────────────────────────────────

/**
 * The standing envelope for the improvement loop (ADR-027): the budget and
 * dollar ceiling that improvement commissions draw against. It is operator
 * config — top-up is manual only — and it can never starve product work: the
 * admission gate requires both envelope headroom AND an empty product queue.
 *
 * The envelope is charged in MEASURED USD: on completion each improvement tree
 * adds its actual dollar spend (the same spend stream the per-tree ceiling
 * debits, ADR-017) to the window's consumed total, and admission of a new
 * improvement root checks REMAINING DOLLARS, not remaining slots — so one
 * expensive tree can defer the next, which a count of trees could never express.
 */
export interface StandingEnvelope {
  budget: Budget;
  /** The window's total USD allowance. Consumed by measured tree spend; manual top-up only. */
  spendCeilingUsd: number;
  /**
   * The dollar ceiling a single improvement tree runs under, and the headroom
   * the admission gate reserves before admitting one: a new improvement root is
   * admitted only when the window's remaining dollars are at least this much, and
   * the admitted tree runs bounded by it (never more than the remaining window).
   * Absent → no per-tree reserve: the window admits while any dollars remain
   * (`consumed < allowance`) and a tree runs under the engine default ceiling —
   * the pre-existing behaviour, preserved for configs that set only
   * `spendCeilingUsd`.
   */
  perTreeCeilingUsd?: number;
}
