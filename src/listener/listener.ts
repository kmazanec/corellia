/**
 * The Listener: the factory's persistent front door.
 *
 * Wraps an Engine + its EventStore to provide:
 *   - Scope-disjoint admission: concurrent intents whose scopes do not overlap
 *     run concurrently; overlapping intents queue (FIFO) until the conflict clears.
 *   - Parking: when a tree ends on a question only a person can answer, whichever
 *     goal asked it, the reservation is released immediately (an unanswered human
 *     never starves overlapping trees), and the intent is held in a parked map
 *     until answered or until tick() closes it at the question's deadline.
 *   - answer(): resume a parked intent by injecting the human's answer as a
 *     trusted memory pointer and re-running (re-entry is an ordinary checkpoint).
 *     A grant opens the authority gate it was asked for; a refusal ends the intent.
 *   - tick(): explicit deadline sweep — no internal timers; the caller owns the clock.
 *
 * Brief-seam design: the Listener is the single authority for park resolution.
 * Before each engine.run() call, it wires its question desk (question-desk.ts) as
 * the Engine's active brief handler via engine._setActiveOnBrief(). Questions are
 * held synchronously when the brief fires — no post-hoc event-scan inference. This
 * guarantees one authority, eliminates the race between the Engine's own onBrief
 * and the Listener's deferred scan, and makes the park contract explicit at the
 * call site.
 *
 * Backward-compatible path: tests that use a ScriptedEngine mock (which ignores
 * the _setActiveOnBrief call) can still drive parks by appending 'blocked' events
 * directly, since the Listener's briefHandler() is the wiring point, not a
 * runtime dependency of the park outcome.
 */

import type { Engine } from '../engine/engine.js';
import type { EventStore, FactoryEvent, ParkHolder } from '../contract/events.js';
import type { Intent, MemoryPointer } from '../contract/goal.js';
import type { Report } from '../contract/report.js';
import type { DecisionBrief } from '../contract/decision.js';
import type { GateAuthority } from '../engine/authority-gate.js';
import { blockedReport } from '../engine/reports.js';
import { verifyEntryPoints } from '../library/script-runner.js';
import { optionalChecksProblem } from '../library/commission-checks.js';
import { declaredScriptsProblem } from '../library/declared-scripts.js';
import { externalNeedsProblem } from '../library/external-needs.js';
import { treeSpendUsd } from '../eventlog/tree-spend.js';
import type { CommissionInput, StandingEnvelope } from '../contract/brief.js';
import { improvementCommission, isImprovementCommission, recordRoutedBlockers } from './improvement-commission.js';
import { bootstrapTarget, declaredScriptsFor, optionalChecksFor } from './greenfield.js';
import { QuestionDesk, type BriefHandler } from './question-desk.js';
import {
  answerPointers,
  grantsIn,
  openParks,
  questionsOf,
  recordClosed,
  refuses,
  unanswered,
  type CommissionQuestions,
} from './questions.js';
import { scopesOverlap } from './scope-overlap.js';

// ── Public input types ────────────────────────────────────────────────────────

// The commission shape is now a frozen contract (ADR-026). It is re-exported here
// so existing consumers that import it from the listener keep working.
export type { CommissionInput } from '../contract/brief.js';

// ── Internal state ────────────────────────────────────────────────────────────

interface Parked {
  input: CommissionInput;
  brief: DecisionBrief;
  deadline: number;
}

/** A park handed out of the listener to a durable queue (ADR-051). */
export interface HandedOffPark {
  question: string;
  options: string[];
  deadline: number;
}

interface Waiter {
  input: CommissionInput;
  extraMemories: MemoryPointer[];
  resolve: (report: Report) => void;
  reject: (err: unknown) => void;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Return the last 'blocked' event emitted for a goal, or null.
 *
 * Used as a backward-compat fallback when the Engine does not support the
 * _setActiveOnBrief seam (e.g. tests that use a ScriptedEngine mock). When the
 * Listener's per-run brief handler fires, it records parks synchronously and
 * this function is never needed on the happy path.
 */
async function lastBlockedEvent(
  store: EventStore,
  goalId: string,
): Promise<Extract<FactoryEvent, { type: 'blocked' }> | null> {
  const events = await store.list({ type: 'blocked' });
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i] as Extract<FactoryEvent, { type: 'blocked' }>;
    if (e.goalId === goalId) return e;
  }
  return null;
}

/**
 * Hands a finished run's blockers to a queue outside this listener, which
 * decides when the improvement work runs (ADR-056).
 */
export type ImprovementMinter = (originId: string, blockers: string[]) => Promise<void>;

// ── Listener ──────────────────────────────────────────────────────────────────

export class Listener {
  private readonly engine: Engine;
  private readonly store: EventStore;
  private readonly now: () => number;
  private readonly defaultTtlMs: number;

  /**
   * Standing envelope for the improvement loop (ADR-027). When present,
   * improvement commissions are admitted only when the envelope has headroom
   * AND the product queue is empty. When absent, the improvement loop is
   * effectively disabled (no auto-admission).
   *
   * Top-up is operator config only (Chunk 2: F-63).
   */
  private readonly standingEnvelope: StandingEnvelope | undefined;
  /** When present, takes every blocked run's blockers instead of this listener's own improvement loop. */
  private readonly mintImprovement: ImprovementMinter | undefined;
  /**
   * The repo the engine's trees run against, used for the declared-scripts
   * capability pre-check when a commission does not name its own `repoRoot`.
   */
  private readonly repoRoot: string | undefined;

  /**
   * Tracked spend against the standing envelope (in USD), decremented per
   * improvement tree completion. Operator must top up via config to restore
   * headroom.
   */
  private envelopeSpentUsd: number = 0;

  /**
   * True while an improvement tree runs or is being charged. The next one
   * waits, so it is admitted on what this one leaves.
   */
  private improving = false;

  /** The commissions of trees actively holding a scope reservation, keyed by intent id. */
  private readonly reservations = new Map<string, CommissionInput>();

  /** Intents waiting for a scope reservation to free. FIFO. */
  private readonly waitQueue: Waiter[] = [];

  /** Parked intents: brief delivered, reservation released, awaiting answer or TTL. */
  private readonly parked = new Map<string, Parked>();

  /** Holds the questions of the trees in flight, and what a person has granted each. */
  private readonly desk: QuestionDesk;

  /** True when this process ends with its runs, so no question can wait for an answer. */
  private readonly unattended: boolean;

  /** Named on every park when this process takes its own up again after a restart. */
  private readonly holder: ParkHolder | undefined;

  /** What each improvement tree has been charged to the envelope so far. */
  private readonly chargedUsd = new Map<string, number>();

  /**
   * Improvement commissions parked because the envelope was exhausted, product
   * work was running or queued, or another improvement was running at admission
   * time. They are re-tried whenever a reservation is released (drainWaitQueue)
   * and whenever an improvement tree has been charged. Visible in GET /status
   * via status().parkedImprovement.
   *
   * ADR-027: product intents are NEVER delayed by improvement work.
   */
  private readonly parkedImprovement: CommissionInput[] = [];

  constructor(opts: {
    engine: Engine;
    store: EventStore;
    now?: () => number;
    defaultTtlMs?: number;
    standingEnvelope?: StandingEnvelope;
    mintImprovement?: ImprovementMinter;
    repoRoot?: string;
    /**
     * Set by a script that ends when its run does. Nobody can answer it later, so
     * every question takes its timeout value at once instead of parking the run.
     */
    unattended?: boolean;
    /** Set by a process that calls {@link restoreParks} when it starts. */
    holder?: ParkHolder;
  }) {
    this.engine = opts.engine;
    this.store = opts.store;
    this.now = opts.now ?? (() => Date.now());
    this.defaultTtlMs = opts.defaultTtlMs ?? 30_000;
    this.standingEnvelope = opts.standingEnvelope;
    this.mintImprovement = opts.mintImprovement;
    this.repoRoot = opts.repoRoot;
    this.holder = opts.holder;
    this.unattended = opts.unattended ?? false;
    this.desk = new QuestionDesk({ running: () => this.reservations.keys(), unattended: this.unattended });
  }

  // ── commission ────────────────────────────────────────────────────────────

  /**
   * The front door. Mints a root Goal (type 'deliver-intent' unless the factory
   * commissioned something else of itself, parentId null) and runs it through
   * the engine, subject to scope-disjoint admission.
   *
   * When the input declares scripts and a repo root is known (the input's own
   * `repoRoot`, else the listener's), a capability pre-check verifies that
   * every declared entry point exists on disk. A missing entry bounces
   * immediately with zero subtree spend.
   *
   * A `greenfield` input gives its empty target repo a first commit before
   * admission; a target that is not plainly empty bounces the same way.
   *
   * Returns a promise that resolves when the tree completes (or parks — parked
   * intents resolve immediately with the blocked report so the caller knows the
   * human question, and the intent surfaces in status().parked).
   */
  commission(input: CommissionInput): Promise<Report> {
    if (input.declaredScripts !== undefined) {
      const problem = declaredScriptsProblem(input.declaredScripts);
      if (problem !== null) return Promise.reject(new Error(`Invalid commission: ${problem}`));
    }
    if (input.optionalChecks !== undefined) {
      const problem = optionalChecksProblem(input.optionalChecks, input);
      if (problem !== null) return Promise.reject(new Error(`Invalid commission: ${problem}`));
    }
    if (input.external !== undefined) {
      const problem = externalNeedsProblem(input.external);
      if (problem !== null) return Promise.reject(new Error(`Invalid commission: ${problem}`));
    }
    if (input.greenfield === true) {
      // The tree creates its declared scripts, so there is no entry point to verify.
      return Promise.resolve().then(() => {
        bootstrapTarget(input, this.repoRoot);
        return this.admit(input);
      });
    }
    const repoRoot = input.repoRoot ?? this.repoRoot;
    if (input.declaredScripts !== undefined && repoRoot !== undefined) {
      const { declaredScripts } = input;
      return verifyEntryPoints(repoRoot, declaredScripts).then((check) =>
        check.ok ? this.admit(input) : Promise.reject(new Error(check.reason)),
      );
    }
    return this.admit(input);
  }

  // ── answer ────────────────────────────────────────────────────────────────

  /**
   * Resume a parked intent with the human's answer.
   *
   * The answer is injected as a trusted memory pointer (content: question + answer)
   * so the re-run's brain sees it as authoritative context. Re-entry is an
   * ordinary checkpoint: the root goal re-runs with the answer pointer in memories.
   *
   * If the scope is now contested, the resume queues like any new commission.
   * `by` is who answered, when the caller knows; it goes on record with the answer.
   */
  async answer(intentId: string, humanAnswer: string, by?: string): Promise<Report> {
    const entry = this.parked.get(intentId);
    if (!entry) {
      return Promise.reject(new Error(`No parked intent with id "${intentId}"`));
    }
    const asked = await this.settling(intentId, () => this.recordAnswer(intentId, humanAnswer, by));
    return this.goOn(entry.input, asked, entry.brief.question, humanAnswer);
  }

  /**
   * Resume an intent parked on `question` with the human's answer, given the
   * intent's own input. {@link answer} resumes one this listener parked; a
   * worker resumes one the job queue held across a hand-off (ADR-051), which
   * this listener may never have seen parked.
   */
  async resume(input: CommissionInput, question: string, humanAnswer: string, by?: string): Promise<Report> {
    return this.goOn(input, await this.recordAnswer(input.id, humanAnswer, by), question, humanAnswer);
  }

  /** Record the answer in the event log so re-entry is a traceable checkpoint. Returns all that was asked before it. */
  private async recordAnswer(intentId: string, answer: string, by: string | undefined): Promise<CommissionQuestions> {
    const asked = await questionsOf(this.store, intentId);
    await this.store.append({ type: 'resumed', at: this.now(), goalId: intentId, answer, ...(by !== undefined ? { by } : {}) });
    return asked;
  }

  /**
   * Start the tree again knowing every answer the commission has had, and holding
   * every grant. An answer that refuses what was asked ends it without a run.
   */
  private async goOn(
    input: CommissionInput,
    { open, answered }: CommissionQuestions,
    question: string,
    humanAnswer: string,
  ): Promise<Report> {
    if (open !== null && refuses(open.brief, humanAnswer)) {
      await recordClosed(this.store, input.id, { brief: open.brief, resolution: 'deny', at: this.now() });
      return blockedReport(`Refused (answered "${humanAnswer}"): ${question}`);
    }

    const answers = [...answered.map((past) => ({ question: past.brief.question, answer: past.answer })), { question, answer: humanAnswer }];
    const memories = answerPointers(input.id, answers);
    this.desk.grant(input.id, grantsIn([...answered, ...(open !== null ? [{ brief: open.brief, answer: humanAnswer }] : [])]));
    const report = await this.admit(input, memories);
    if (this.chargedUsd.has(input.id)) await this.chargeEnvelope(input.id);
    return report;
  }

  /**
   * Take a park off the map while `settle` puts its end on record, so that an
   * answer and the deadline cannot both settle it. It goes back if that fails.
   */
  private async settling<T>(intentId: string, settle: () => Promise<T>): Promise<T> {
    const entry = this.parked.get(intentId);
    this.parked.delete(intentId);
    try {
      return await settle();
    } catch (err) {
      if (entry !== undefined) this.parked.set(intentId, entry);
      throw err;
    }
  }

  /**
   * Take up the commissions an earlier run of this process left parked in the
   * log, so each can still be answered, or closed at its deadline. Call once, at
   * start.
   */
  async restoreParks(): Promise<string[]> {
    const parks = this.holder === undefined ? [] : await openParks(this.store, this.holder);
    for (const park of parks) this.parked.set(park.input.id, park);
    return parks.map((park) => park.input.id);
  }

  /**
   * Hand a parked intent to a durable queue: remove it from this listener's
   * parked map (so {@link tick} never bounces it here) and return what the
   * queue needs to hold it. Null when `intentId` is not parked.
   */
  handOffParked(intentId: string): HandedOffPark | null {
    const entry = this.parked.get(intentId);
    if (!entry) return null;
    this.parked.delete(intentId);
    return { question: entry.brief.question, options: entry.brief.options, deadline: entry.deadline };
  }

  // ── tick ──────────────────────────────────────────────────────────────────

  /**
   * Explicit deadline sweep. No internal timers — the caller owns the clock.
   * Closes every park whose question has run out of time (see {@link expire}) and
   * returns the intents by how they closed.
   */
  async tick(now?: number): Promise<{ bounced: string[]; denied: string[] }> {
    const t = now ?? this.now();
    const closed: Record<'bounce' | 'deny', string[]> = { bounce: [], deny: [] };
    for (const [id, entry] of [...this.parked]) {
      if (t < entry.deadline || !this.parked.has(id)) continue;
      const resolution = await this.expire(id, t);
      if (resolution !== null) closed[resolution].push(id);
    }
    return { bounced: closed.bounce, denied: closed.deny };
  }

  /**
   * Close the question an intent is parked on, now that nobody answered it in
   * time: its own timeout value applies, and goes on record. The log says which
   * question that is, so whoever holds the park may call this. Null when the log
   * shows no open question, because someone else has answered or closed it.
   */
  async expire(intentId: string, at: number = this.now()): Promise<'deny' | 'bounce' | null> {
    return this.settling(intentId, async () => {
      const { open } = await questionsOf(this.store, intentId);
      if (open === null) return null;
      const resolution = unanswered(open.brief);
      await recordClosed(this.store, intentId, { brief: open.brief, resolution, at });
      return resolution;
    });
  }

  // ── status ────────────────────────────────────────────────────────────────

  /**
   * Tiny Live-Run read surface: what is running, queued, parked, and parked-for-
   * improvement right now.
   *
   * `parkedImprovement` lists improvement commissions that could not be admitted
   * because the standing envelope was exhausted or the product queue was non-empty
   * (ADR-027: product intents are never delayed by improvement work). These are
   * re-tried once a product reservation clears.
   */
  status(): {
    running: string[];
    queued: string[];
    parked: { id: string; question: string; deadline: number }[];
    parkedImprovement: string[];
    improvementEnvelope?: { consumedUsd: number; allowanceUsd: number; remainingUsd: number };
  } {
    return {
      running: [...this.reservations.keys()],
      queued: this.waitQueue.map((w) => w.input.id),
      parked: [...this.parked.entries()].map(([id, p]) => ({
        id,
        question: p.brief.question,
        deadline: p.deadline,
      })),
      // Improvement commissions waiting on envelope headroom + empty product queue.
      parkedImprovement: this.parkedImprovement.map((c) => c.id),
      // The USD standing envelope's consumed/remaining, when an envelope is
      // configured (ADR-027). Absent when the improvement loop is disabled.
      ...(this.standingEnvelope !== undefined
        ? {
            improvementEnvelope: {
              consumedUsd: this.envelopeSpentUsd,
              allowanceUsd: this.standingEnvelope.spendCeilingUsd,
              remainingUsd: Math.max(0, this.standingEnvelope.spendCeilingUsd - this.envelopeSpentUsd),
            },
          }
        : {}),
    };
  }

  // ── briefHandler ──────────────────────────────────────────────────────────

  /**
   * Return a bound onBrief callback suitable for wiring as the Engine's
   * constructor-level onBrief option.
   *
   * A brief only a person can answer is held, so runIntent can park the intent
   * without scanning events. Any other brief takes its own onTimeout at once.
   *
   * Wire-up example:
   *   const listener = new Listener({ engine, store });
   *   // Pass listener.briefHandler() as engineOpts.onBrief at Engine construction.
   *
   * This method exists as a public seam for callers that construct the Engine
   * separately and want to wire the Listener as the park authority without
   * giving up control of Engine construction.
   */
  briefHandler(): BriefHandler {
    return this.desk.onBrief;
  }

  // ── internals ────────────────────────────────────────────────────────────

  /** Run a commission now, or queue it behind the reservation it overlaps. */
  private admit(input: CommissionInput, extraMemories: MemoryPointer[] = []): Promise<Report> {
    if (!this.hasConflict(input.scope)) return this.runIntent(input, extraMemories);
    return new Promise<Report>((resolve, reject) => {
      this.waitQueue.push({ input, extraMemories, resolve, reject });
    });
  }

  /** True if any active reservation overlaps the given scope. */
  private hasConflict(scope: string[]): boolean {
    for (const reserved of this.reservations.values()) {
      if (scopesOverlap(scope, reserved.scope)) return true;
    }
    return false;
  }

  /**
   * Acquire the reservation, wire the question desk as the brief authority, run
   * the engine, then park on what the tree left open, or release + drain the wait
   * queue.
   *
   * Park detection (authoritative path): the desk holds each question as the Engine
   * raises it. A tree that ends with blockers waits on the last one it left open; a
   * tree that ends clean got there without the answer, so there is nothing to ask.
   * The event-scan fallback covers ScriptedEngine mocks used in tests that append
   * blocked events directly without an onBrief seam.
   */
  private async runIntent(
    input: CommissionInput,
    extraMemories: MemoryPointer[],
  ): Promise<Report> {
    this.reservations.set(input.id, input);

    const declaredScripts = declaredScriptsFor(input);
    const optionalChecks = optionalChecksFor(input);
    const rootGoal = {
      id: input.id,
      type: input.rootType ?? 'deliver-intent',
      parentId: null as null,
      title: input.title,
      spec: input.spec,
      intent: (input.intent ?? 'production') as Intent,
      scope: input.scope,
      budget: input.budget,
      memories: extraMemories,
      // Per-commission ceiling threads onto the root goal; when absent the engine
      // applies its learning-phase default ($15). Never subdivided (bounds the tree).
      ...(input.spendCeilingUsd !== undefined
        ? { spendCeilingUsd: input.spendCeilingUsd }
        : {}),
      // The commission's own check vocabulary rides the root goal; the engine
      // layers it over its default sandbox for this tree only.
      ...(declaredScripts !== undefined ? { declaredScripts } : {}),
      ...(input.declaredCaptures !== undefined ? { declaredCaptures: input.declaredCaptures } : {}),
      ...(optionalChecks.length > 0 ? { optionalChecks } : {}),
      ...(input.external !== undefined ? { external: input.external } : {}),
    };

    let report: Report;
    try {
      this.briefSeam?.(this.desk.onBrief, this.desk.onGate);
      report = await this.engine.run(rootGoal);
    } catch (err) {
      // A brief this run raised before it failed must not park the next run of the same intent.
      this.desk.close(input.id);
      this.release(input.id);
      throw err;
    }
    const held = this.desk.close(input.id);
    if (report.blockers.length > 0) {
      const question = held ?? (await this.scannedPark(input.id));
      // A parked run did not complete: it is suspended, so it mints no improvement.
      if (question !== undefined) {
        await this._applyPark(input, question);
        return report;
      }
    }

    this.release(input.id);

    // ── Mint-on-complete (ADR-027) ───────────────────────────────────────────
    // A completed run with blockers mints exactly ONE improve-factory commission.
    // Improvement work never mints more of itself: that is the runaway guard.
    if (report.blockers.length > 0 && !isImprovementCommission(input)) {
      await this.routeBlockers(input.id, report.blockers);
    }

    return report;
  }

  /** Where an engine takes its brief authority. A mock engine may lack it; its parks are read from the log. */
  private get briefSeam(): ((onBrief: BriefHandler | undefined, onGate?: GateAuthority) => void) | undefined {
    const engine: Partial<Engine> = this.engine;
    return engine._setActiveOnBrief?.bind(this.engine);
  }

  /** The park brief an engine without {@link briefSeam} left in the log. */
  private async scannedPark(intentId: string): Promise<DecisionBrief | undefined> {
    if (this.unattended || this.briefSeam !== undefined) return undefined;
    const last = await lastBlockedEvent(this.store, intentId);
    return last?.brief.onTimeout === 'park' ? last.brief : undefined;
  }

  /** Free the run's scope, and let whatever it held up go ahead. */
  private release(intentId: string): void {
    this.reservations.delete(intentId);
    if (this.reservations.size === 0) this.briefSeam?.(undefined);
    this.drainWaitQueue();
  }

  /** Hand a finished run's blockers to the outside queue, or mint and admit the improvement here. */
  private async routeBlockers(originId: string, blockers: string[]): Promise<void> {
    if (this.mintImprovement !== undefined) {
      await this.mintImprovement(originId, blockers);
      return;
    }
    const commissionId = `improve-${originId}-${this.now()}`;
    await recordRoutedBlockers(this.store, { id: originId }, blockers, commissionId, this.now);
    const commission = await improvementCommission(this.store, commissionId, { id: originId }, blockers);
    // Fire-and-forget: the originating run is over; the improvement tree runs
    // after it, inside the standing envelope.
    void this.commissionImprovement(commission);
  }

  /**
   * Admit an improvement commission subject to the standing envelope (ADR-027).
   *
   * Admission requires all of:
   *   (a) envelope headroom: spendCeilingUsd > envelopeSpentUsd + tree cost estimate
   *   (b) empty product queue: no non-improvement intent is queued or running
   *   (c) no other improvement tree running, so each is admitted on what the
   *       last one left
   *
   * An improvement commission that fails admission is parked in `parkedImprovement`
   * and re-tried by drainParkedImprovement when a tree ends.
   *
   * When no standing envelope is configured, improvement commissions are silently
   * dropped (the loop is disabled — the operator must supply STANDING_BUDGET_JSON
   * and STANDING_SPEND_CEILING_USD to enable it).
   *
   * ADR-027: product intents are NEVER delayed by improvement work.
   */
  private commissionImprovement(commission: CommissionInput): Promise<Report | undefined> {
    if (!this.standingEnvelope) {
      // No envelope configured — improvement loop disabled. This is expected
      // in dev/test environments that don't want autonomous improvement runs.
      return Promise.resolve(undefined);
    }

    if (!this.mayRunImprovement()) {
      // Park the commission until conditions are met.
      this.parkedImprovement.push(commission);
      return Promise.resolve(undefined);
    }

    return this.runImprovementIntent(commission);
  }

  private mayRunImprovement(): boolean {
    return !this.improving && this.hasEnvelopeHeadroom() && !this.hasProductActivity();
  }

  /**
   * True when the standing envelope has USD headroom for another improvement
   * tree. Admission checks REMAINING DOLLARS, not remaining slots — one expensive
   * tree can exhaust the window that many cheap trees would have shared (ADR-027's
   * "improvement never starves product" is now a cost property, not a count
   * property). When `perTreeCeilingUsd` is set the gate RESERVES a tree's worth
   * of dollars: it admits only when remaining >= perTreeCeilingUsd, so a window
   * whose remainder cannot fund a whole tree defers the next root. Absent the
   * reserve, the gate admits while any dollars remain — the pre-existing shape.
   *
   * Conservative: cost-silent spend counts as 0 (see `measuredUsd`), so
   * the envelope can under-charge but never over-charge; it errs toward admitting.
   */
  private hasEnvelopeHeadroom(): boolean {
    if (!this.standingEnvelope) return false;
    const remaining = this.standingEnvelope.spendCeilingUsd - this.envelopeSpentUsd;
    const reserve = this.standingEnvelope.perTreeCeilingUsd;
    return reserve !== undefined ? remaining >= reserve : remaining > 0;
  }

  /**
   * True when any non-improvement intent is currently running or queued.
   * This is the "empty product queue" gate from ADR-027: improvement work never
   * competes with or delays product work.
   */
  private hasProductActivity(): boolean {
    // Any running reservation that is NOT an improvement commission.
    for (const input of this.reservations.values()) {
      if (!isImprovementCommission(input)) return true;
    }
    // Any waiter in the queue that is NOT an improvement commission.
    for (const waiter of this.waitQueue) {
      if (!isImprovementCommission(waiter.input)) return true;
    }
    return false;
  }

  /**
   * Run an improvement commission, charging the envelope its MEASURED USD spend
   * on completion — the same spend stream the per-tree dollar ceiling debits
   * (ADR-017), read back from the event log after the tree finishes. A tree that
   * spends most of the allowance defers the next improvement root; a cheap tree
   * barely moves the total. ADR-027: top-up is operator config only — the
   * listener never auto-tops-up.
   *
   * A failed run still charges whatever it spent before failing (a crashed tree
   * that burned dollars must not be free), read from the log the same way.
   */
  private async runImprovementIntent(commission: CommissionInput): Promise<Report | undefined> {
    if (!this.standingEnvelope) return undefined;

    // Use the envelope's budget for the improvement tree, not the commission's
    // own default budget. The envelope budget is the operator-configured allowance.
    // Bound the tree's dollar spend to what the window can actually fund: the
    // smaller of the per-tree ceiling (if configured) and the remaining window, so
    // a single tree can never overspend the envelope it draws against (ADR-017).
    const remaining = this.standingEnvelope.spendCeilingUsd - this.envelopeSpentUsd;
    const treeCeiling = this.standingEnvelope.perTreeCeilingUsd;
    const spendCeilingUsd = treeCeiling !== undefined ? Math.min(treeCeiling, remaining) : remaining;
    const enveloped: CommissionInput = {
      ...commission,
      budget: this.standingEnvelope.budget,
      ...(spendCeilingUsd > 0 ? { spendCeilingUsd } : {}),
    };

    this.improving = true;
    try {
      return await this.runIntent(enveloped, []).catch(() => undefined);
    } finally {
      // A run that threw is charged too: any dollars it spent before failing
      // are real and must count against the window.
      await this.chargeEnvelope(commission.id);
      this.improving = false;
      this.drainParkedImprovement();
    }
  }

  /**
   * Add an improvement tree's measured USD spend to the envelope's consumed
   * total. Read from the same usage-bearing events the per-tree ceiling debits;
   * cost-silent spend counts as 0 (the envelope under-charges rather than
   * over-charges spend it cannot see). A tree that parked and went on is charged
   * again for what it has spent since. Never auto-tops-up (ADR-027).
   */
  private async chargeEnvelope(rootId: string): Promise<void> {
    const total = await treeSpendUsd(this.store, rootId);
    this.envelopeSpentUsd += total - (this.chargedUsd.get(rootId) ?? 0);
    this.chargedUsd.set(rootId, total);
  }

  /** Record the park: release reservation, write parked event, add to parked map. */
  private async _applyPark(input: CommissionInput, brief: DecisionBrief): Promise<void> {
    const ttl = brief.deadlineMs > 0 ? brief.deadlineMs : this.defaultTtlMs;
    const deadline = this.now() + ttl;

    await this.store.append({
      type: 'parked',
      at: this.now(),
      goalId: input.id,
      brief,
      ttlMs: ttl,
      ...(this.holder !== undefined ? { heldBy: this.holder } : {}),
    });

    this.parked.set(input.id, { input, brief, deadline });
    this.release(input.id);
  }

  /**
   * After a reservation is released, start the waiters it held up, then retry
   * parked improvement work if that left no product work running or queued.
   */
  private drainWaitQueue(): void {
    this.startWaiters();
    this.drainParkedImprovement();
  }

  /**
   * Walk the wait queue and start every waiter whose scope no longer conflicts
   * — with existing reservations and with other waiters we are about to start in
   * the same pass (so two disjoint waiters both advance, not just the head of
   * the queue).
   */
  private startWaiters(): void {
    // Two-pass: identify which waiters can start, then start them.
    const startIndices: number[] = [];
    // Scopes we're about to reserve in this drain pass (to detect mutual conflicts).
    const pendingScopes: string[][] = [];

    for (let i = 0; i < this.waitQueue.length; i++) {
      const waiter = this.waitQueue[i]!;
      const conflictsExisting = this.hasConflict(waiter.input.scope);
      const conflictsPending = pendingScopes.some((s) =>
        scopesOverlap(waiter.input.scope, s),
      );
      if (!conflictsExisting && !conflictsPending) {
        startIndices.push(i);
        pendingScopes.push(waiter.input.scope);
      }
    }

    // Collect the waiter objects before mutating the queue.
    const toStart = startIndices.map((i) => this.waitQueue[i]!);

    // Remove them from the queue, back-to-front to keep indices stable.
    for (let k = startIndices.length - 1; k >= 0; k--) {
      this.waitQueue.splice(startIndices[k]!, 1);
    }

    // Fire each waiter's run as an independent async task.
    for (const waiter of toStart) {
      this.runIntent(waiter.input, waiter.extraMemories).then(waiter.resolve, waiter.reject);
    }
  }

  /**
   * Start the oldest parked improvement commission if admission would now let it
   * run. Called whenever a tree releases its reservation and whenever an
   * improvement tree has been charged.
   */
  private drainParkedImprovement(): void {
    if (this.parkedImprovement.length === 0 || !this.mayRunImprovement()) return;
    void this.runImprovementIntent(this.parkedImprovement.shift()!);
  }
}
