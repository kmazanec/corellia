/**
 * The recursive engine — the single operation that is the factory.
 * receive → decide → (satisfy | split | block) → integrate → emit
 *
 * The DECIDE path integrates the structure flywheel: before a non-leaf goal is
 * decided, the engine looks up the split that has worked for goals of its shape
 * and shows it to the brain. An unsigned one is evidence to weigh; a split of a
 * goal whose shape has a signed one is held to its steps. A shape with nothing to
 * offer may trigger a terraced scan — k lens-diverse candidates ranked by
 * judge-split — when the goal-type declares scan.k > 1. Once the whole tree has
 * ended, each split it used is counted for or against its pattern. Promotion to
 * trusted is a human-signoff step the engine never performs.
 */

import type { Goal } from '../contract/goal.js';
import type { Artifact, Report } from '../contract/report.js';
import type { EventStore } from '../contract/events.js';
import type { Brain } from '../contract/brain.js';
import type { Registry } from '../contract/goal-type.js';
import type { MemoryView } from '../contract/memory.js';
import type { SensitivityFact } from '../contract/risk.js';
import type { PatternStore } from '../contract/pattern.js';
import type { ToolBroker } from '../contract/tool.js';
import { lintLibrary } from '../library/constitution.js';
import { DEFAULT_SENSITIVITY } from '../library/risk.js';
import { loadFamilySkill } from '../library/skills.js';
import { curateTools } from '../memory/curate-tools.js';
import type { CheckContext } from '../contract/goal-type.js';
import {
  type SandboxAssembly,
  type SandboxConfig,
} from './assembly.js';
import type { GateAuthority } from './authority-gate.js';
import {
  WORST_CASE_PRICE_PER_TOKEN,
  type TreeState,
} from './tree-spend.js';
import { repoShapeHint as buildRepoShapeHint } from './repo-shape-hint.js';
import { memoryRoutingFor, type MemoryRouting } from './report-memory.js';
import { runRootGoal } from './root-runner.js';
import type { EngineOptions, JobBinding } from './options.js';
import { createRecursiveRunner } from './recursive-runner.js';
import { stoppedRun } from './stopped-run.js';

export { WORST_CASE_PRICE_PER_TOKEN };
export type { EngineOptions, EngineKnowledge, JobBinding } from './options.js';

export class Engine {
  private readonly registry: Registry;
  private readonly brain: Brain;
  private readonly store: EventStore;
  private readonly sharedStore: EventStore | undefined;
  private readonly memory: MemoryView;
  private readonly now: () => number;
  private readonly goldenCapture: boolean;
  private readonly enforceToolCallBudget: boolean;
  private readonly onBrief:
    | ((
        brief: import('../contract/decision.js').DecisionBrief,
      ) => Promise<'deny' | 'park' | 'bounce' | 'answered'>)
    | undefined;
  private readonly sensitivity: SensitivityFact[];
  private readonly onGate: GateAuthority | undefined;
  private readonly patterns: PatternStore | undefined;
  private readonly broker: ToolBroker | undefined;
  private readonly sandbox: SandboxConfig | undefined;
  private readonly knowledge: EngineOptions['knowledge'];
  private readonly recordLearned: EngineOptions['recordLearned'];

  /**
   * The composed sandbox assembly for the in-flight tree, set by run() at the
   * root when a SandboxConfig is present and cleared in the finally. While set,
   * it supplies the tree-scoped broker (overriding EngineOptions.broker) and the
   * per-goal CheckContext factory; absent, the engine uses the plain broker.
   *
   * Why single-tree-per-instance: Engine.run() is single-tree-per-instance —
   * concurrent root runs on the same Engine instance are NOT supported. Each
   * concurrent tree must use its own Engine instance. This field is set once at
   * the root and cleared in the finally; a second concurrent run() call would
   * silently clobber it and corrupt the broker/CheckContext of the first tree.
   */
  private _activeAssembly: SandboxAssembly | undefined = undefined;

  /** The broker the step loop should use: the assembly's beats the plain option. */
  private get effectiveBroker(): ToolBroker | undefined {
    return this._activeAssembly?.broker ?? this.broker;
  }

  /**
   * The CheckContext an executing deterministic check receives for `goalId`.
   * Undefined when no sandbox is active — artifact-only checks ignore it and a
   * runScriptCheck fails safe with "no exec context" exactly as before.
   */
  private checkContextFor(goalId: string): CheckContext | undefined {
    return this._activeAssembly?.checkContextFor(goalId);
  }

  /**
   * Per-run brief handler override. When set (typically by the Listener), it
   * takes precedence over the constructor-level onBrief for the duration of
   * the run and all recursive child runs under the same tree. Reset to
   * undefined by the Listener after engine.run() returns.
   *
   * This is the single seam the Listener uses to become the park authority
   * without requiring a new Engine instance per intent.
   */
  private _activeOnBrief:
    | ((
        brief: import('../contract/decision.js').DecisionBrief,
      ) => Promise<'deny' | 'park' | 'bounce' | 'answered'>)
    | undefined = undefined;

  /** The grants people have given the runs in flight, from the same authority as {@link _activeOnBrief}. */
  private _activeOnGate: GateAuthority | undefined = undefined;

  /**
   * Register a per-run brief handler that overrides the constructor-level one,
   * with the grants its answers have given. Called by the Listener before
   * engine.run() and cleared after. Not part of the public API contract — callers
   * outside the Listener should use onBrief and onGate at construction time.
   */
  _setActiveOnBrief(
    handler:
      | ((
          brief: import('../contract/decision.js').DecisionBrief,
        ) => Promise<'deny' | 'park' | 'bounce' | 'answered'>)
      | undefined,
    onGate?: GateAuthority,
  ): void {
    this._activeOnBrief = handler;
    this._activeOnGate = onGate;
  }

  /** The operator's standing rule on a gated goal, else what a person has granted this run. */
  private readonly ruleOnGate: GateAuthority = async (goal, risk, wanted) =>
    (await this.onGate?.(goal, risk, wanted)) ?? this._activeOnGate?.(goal, risk, wanted);

  /** The job the engine is bound to, and what each run brings while it is bound to none. */
  private bound: JobBinding | null = null;
  private readonly bindRun: EngineOptions['bindRun'];

  /** What the run in flight brings; empty when it uses the engine's own brain and sandbox. */
  private job: JobBinding = {};

  /**
   * Run the trees that follow for one job, until called again; null unbinds it,
   * and with it the job's keys. Bind between runs only: like the rest of this
   * instance, a binding serves one tree at a time.
   */
  bindJob(job: JobBinding | null): void {
    this.bound = job;
    this.job = job ?? {};
  }

  /** Resolve the effective brief handler: per-run override beats constructor-level. */
  private get effectiveOnBrief() {
    return this._activeOnBrief ?? this.onBrief;
  }

  constructor(opts: EngineOptions) {
    // CONSTITUTION AT THE BOUNDARY: an engine cannot be constructed over an
    // unconstitutional library — violations are caught here, not at runtime.
    // Structural checks only: skill-file coverage is enforced by the npm test
    // chain (npm run lint, which runs scripts/lint-library.ts with defaults), not
    // at runtime. Synthetic test types with stub families would fail the skill
    // check needlessly.
    const defs = opts.registry.names().map((n) => opts.registry.get(n));
    const violations = lintLibrary(defs, { checkSkills: false });
    if (violations.length > 0) {
      throw new Error(
        `Library fails constitution check:\n${violations.map((v) => `  • ${v}`).join('\n')}`,
      );
    }

    this.registry = opts.registry;
    this.brain = opts.brain;
    this.store = opts.store;
    this.sharedStore = opts.sharedStore;
    this.memory = opts.memory;
    this.now = opts.now ?? (() => Date.now());
    this.goldenCapture = opts.goldenCapture ?? false;
    this.enforceToolCallBudget = opts.enforceToolCallBudget ?? false;
    this.bindRun = opts.bindRun;
    this.onBrief = opts.onBrief;
    this.sensitivity = opts.sensitivity ?? DEFAULT_SENSITIVITY;
    this.onGate = opts.onGate;
    this.patterns = opts.patterns;
    this.broker = opts.broker;
    this.sandbox = opts.sandbox;
    this.knowledge = opts.knowledge;
    this.recordLearned = opts.knowledge?.persist ?? opts.recordLearned;
  }

  async run(goal: Goal): Promise<Report> {
    this.job = this.bound ?? this.bindRun?.() ?? {};
    return runRootGoal({
      goal,
      stopped: this.job.refusal,
      sandbox: this.job.sandbox ?? this.sandbox,
      registry: this.registry,
      store: this.store,
      now: this.now,
      patterns: this.patterns,
      engineTools: (treeState) => curateTools(this.memoryRouting(treeState)),
      setActiveAssembly: (assembly) => {
        this._activeAssembly = assembly;
      },
      runTree: async (treeState, root) =>
        this.runJobTree((await this._activeAssembly?.external.withFacts(root)) ?? root, treeState),
    });
  }

  /**
   * Run the root goal, and reject when it failed because its credentials were
   * refused, its job was lost, or its pull request moved under it.
   */
  private async runJobTree(goal: Goal, treeState: TreeState): Promise<Report> {
    const ended = await this._run(goal, treeState).catch((err: unknown) => ({ err }));
    const failed = 'err' in ended || ended.blockers.length > 0;
    const refused = failed ? (treeState.stopped?.() ?? null) : null;
    if (refused !== null) {
      // A job's queue closes its record. Of a run with no job, the log is the only one there is.
      if (this.bound === null) await this.store.append(stoppedRun(goal.id, refused.message, this.now()));
      throw refused;
    }
    if ('err' in ended) throw ended.err;
    return ended;
  }

  private memoryRouting(treeState: TreeState): MemoryRouting {
    const { store, sharedStore, registry, goldenCapture, now } = this;
    const routing = memoryRoutingFor(
      { store, sharedStore, brain: this.job.brain ?? this.brain, registry, goldenCapture, now },
      treeState,
      (this.job.sandbox ?? this.sandbox)?.repoRoot,
    );
    const confined = this.job.confineMemory;
    return confined === undefined ? routing : { ...routing, confined };
  }

  private async _run(goal: Goal, treeState: TreeState): Promise<Report> {
    return createRecursiveRunner({
      registry: this.registry,
      brain: this.job.brain ?? this.brain,
      store: this.store,
      sharedStore: this.sharedStore,
      memory: this.memory,
      now: this.now,
      goldenCapture: this.goldenCapture,
      enforceToolCallBudget: this.enforceToolCallBudget,
      sensitivity: this.sensitivity,
      onGate: this.ruleOnGate,
      onBrief: () => this.effectiveOnBrief,
      patterns: this.patterns,
      knowledge: this.job.knowledge ?? this.knowledge,
      effectiveBroker: () => this.effectiveBroker,
      activeWorktree: () => this._activeAssembly?.worktree,
      externalWorld: () => this._activeAssembly?.external,
      checkContextFor: (goalId) => this.checkContextFor(goalId),
      persistLeafKnowledge: (persistGoal, artifact) =>
        this.persistLeafKnowledge(persistGoal, artifact),
      runChild: (childGoal, childTreeState) => this._run(childGoal, childTreeState),
      decideSkillBlock: (goalType) => this.decideSkillBlock(goalType),
      repoShapeHint: (goalForShape) => this.repoShapeHint(goalForShape),
    }).run(goal, treeState);
  }

  /**
   * Persist a passing leaf's artifact through the assembly-supplied knowledge
   * hook (helpers over emission convention). Called at every
   * leaf-success emission site in the attempt loop, AFTER the gate verdict has
   * passed and BEFORE the 'emitted' event is appended, so a knowledge-written /
   * knowledge-facts-written event lands ahead of the leaf's emission in the log.
   *
   * No-op when neither the persist hook nor `recordLearned` is wired. The hook itself
   * decides whether the goal is a learn type and whether artifact.text parses —
   * the engine stays free of knowledge-shape knowledge (it lives in assembly).
   * A looked-up external fact goes on record here too, with or without knowledge
   * wiring: a tree that builds needs its facts even when it maps nothing.
   */
  private async persistLeafKnowledge(goal: Goal, artifact: Artifact): Promise<void> {
    await this._activeAssembly?.external.recordFact(goal, artifact);
    const record = this.job.knowledge?.persist ?? this.recordLearned;
    await record?.(goal, artifact, this._activeAssembly?.worktree);
  }

  /**
   * The family skill block for a goal type, for injection into the DECIDE call —
   * the preamble plus the type's section, the same shape the step-loop harness
   * uses. Carries the satisfy-vs-split criterion so the brain decides with craft,
   * not blind. Returns undefined when the family has no loadable skill.
   */
  private decideSkillBlock(goalType: string): string | undefined {
    if (!this.registry.has(goalType)) return undefined;
    const familySkill = loadFamilySkill(this.registry.get(goalType).family);
    if (!familySkill) return undefined;
    const section = familySkill.sectionFor(goalType);
    const preamble = familySkill.full.split(/\n## /)[0]!.trim();
    const parts: string[] = [];
    if (preamble) parts.push(preamble);
    if (section) parts.push(section.trim());
    return parts.length > 0 ? parts.join('\n\n') : undefined;
  }

  /**
   * A cheap factual size signal for a WHOLE-REPO `map-repo` decide call (AC-4
   * run #6): the comprehend skill carries a "8+ subsystems → split immediately"
   * rule, but the brain was deciding blind and chose satisfy, then could not map
   * a 259-file repo in one node. Counting top-level source dirs + tracked files
   * lets the brain apply that rule on real data. Returns undefined when there is
   * no active sandbox, the goal is not a whole-repo map, or the scan fails — in
   * which case the decide falls back to the goal-context-only behavior. Scoped
   * goals (non-empty scope) are excluded: scoping already bounds them.
   */
  private repoShapeHint(goal: Goal): string | undefined {
    return buildRepoShapeHint(goal, this._activeAssembly?.worktree.root);
  }
}
