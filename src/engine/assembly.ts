/**
 * Assembly: the composition layer that binds the six iteration-3 modules into a
 * single sandboxed tree. The engine asks this module, at the tree root, to open
 * a worktree, construct the one broker bound to that worktree, and manufacture
 * the per-goal CheckContext the deterministic gate reads.
 *
 * Trust posture (ADR-016): the worktree's child scripts run with a SCRUBBED
 * environment — the factory's own secrets (OpenRouter keys, database URLs) are
 * deleted before the repo's declared scripts ever see them. PATH/HOME and the
 * rest of the benign shell environment are kept so node and the toolchain still
 * resolve.
 */

import type { EventStore } from '../contract/events.js';
import type { Registry, CheckContext, GoalTypeDef, DeterministicCheck } from '../contract/goal-type.js';
import type { Goal } from '../contract/goal.js';
import type { ToolBroker, ToolImpl } from '../contract/tool.js';
import type { ScriptResult } from '../contract/tool.js';
import type { DeclaredCaptures } from '../contract/capture.js';
import { Broker } from './broker.js';
import { createFileTools } from './tools.js';
import { createCaptureRunner, loggingCaptureRunner } from '../library/capture-runner.js';
import {
  createScriptRunner,
  runScriptTool,
  loggingScriptRunner,
  createCommandRunner,
  runCommandTool,
  loggingCommandRunner,
  type ScriptRunner,
  type DeclaredScripts,
} from '../library/script-runner.js';
import type { GitTokenSource } from './git-token.js';
import { pushBranchTool, openPrTool, type FetchTransport } from './pr-tools.js';
import { createBaseScriptRunner } from './base-checkout.js';
import { repoEnv } from './scrub-env.js';
import { fileIssueTool, updateIssueTool } from './issue-tools.js';
import { openExternalWorld, type ExternalConfig, type ExternalWorld } from './external/world.js';
import { existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { openTreeWorktree, type TreeWorktree } from './worktree.js';
import { reapTreeWorktrees } from './worktree-reaper.js';
import { retrievalTools, type RetrievalDeps } from '../library/retrieval.js';
import type { SemanticIndex } from '../library/semantic-search/semantic-index.js';
import { semanticSearchTools } from '../library/semantic-search/tool.js';
import { scanImports } from '../library/imports.js';
import { knowledgeKey } from '../memory/repo-key.js';
import {
  architectureCheck,
  stackCheck,
  conventionsCheck,
  testScaffoldCheck,
  depsCheck,
  credentialsCheck,
  designSystemCheck,
  diveAnchorCheck,
  mapRepoCheck,
  type ArchScanFn,
  type ScanEdge,
} from '../library/knowledge-checks.js';
import { extractArtifactPayload } from '../library/knowledge-checks.js';
import { writeKnowledge, writeRegionFacts } from '../library/knowledge.js';
import type { MissingRequirement } from '../library/coverage.js';
import type { ChildPlan } from '../contract/decision.js';
import type { Artifact } from '../contract/report.js';
import type { KnowledgeArtifact, KnowledgeCategory, RegionFacts } from '../contract/knowledge.js';
import { anchoredPaths, commitRead, coverageKnowledge, filedArtifacts, filedRegionFacts, gitHeadSha, pathsOverlap } from './filed-knowledge.js';
import type { EngineKnowledge, RecordLearned } from './options.js';
import { scopeWatchedTool } from './scope-watch.js';
import { reviewablePr } from './reviewable-pr.js';
import { onePerJob } from './job-pull-request.js';
import { endedWith, heldBroker, heldChecks, type RunHold } from './run-hold.js';
import { rootGoal } from './root-goal.js';
import { goalText } from '../library/anchor-grounding.js';

/**
 * The optional sandbox/assembly configuration the engine accepts. When present
 * the tree root opens a worktree against `repoRoot` and binds the broker to it;
 * `declaredScripts` is the name → entry-point map the run_script tool runs from.
 */
export interface SandboxConfig {
  /** The target repo the tree operates against; its worktree becomes the broker root. */
  repoRoot: string;
  /** The declared script entry points (name → repo-relative path) run_script may invoke. */
  declaredScripts: DeclaredScripts;
  /**
   * Optional knowledge/eyes wiring . When truthy, the assembly registers
   * the five read-only retrieval ToolImpls (find_symbol / find_exemplar /
   * conventions_for / stack_versions / impact) in the broker table, backed by
   * the real import scanner and the store's knowledge projection. When absent or
   * false, the broker carries only the iteration-03 tools — byte-identical
   * behavior. The engine's coverage gate is wired separately via
   * EngineOptions.knowledge (see {@link assembleKnowledgeWiring}); this flag only
   * governs the retrieval tools the broker exposes.
   */
  knowledge?: boolean;
  /**
   * The repo's embedding index (ADR-057). When present, the broker carries
   * `semantic_search`; absent (no embedding provider configured), no leaf is
   * offered the tool.
   */
  semanticIndex?: SemanticIndex;
  /**
   * Optional PR-boundary wiring (ADR-025). When present, registers `push_branch`
   * and `open_pr` ToolImpls in the broker for trees whose goal type holds
   * `repo.branch` / `repo.pr` grants (`open-pr`). The `repoSlug`
   * is `owner/repo` derived from the origin remote — used by `open_pr` to
   * construct the GitHub REST URL. The optional `fetchTransport` is the
   * injectable network transport; absent → `realFetchTransport` (global fetch).
   * Absent → broker carries only the iteration-03 and retrieval tools.
   *
   * `factoryRepoSlug`: the `owner/repo` slug of the factory's OWN repo (e.g.
   * `acme/corellia`). The process-clean gate narrows to ALWAYS_DANGEROUS_PATTERNS
   * only when the push's `repoSlug` equals this value — i.e., when the target
   * genuinely IS the factory's own repo. Set this ONLY for the live:self /
   * improve-factory-to-own-repo path. Leave unset (or omit) for foreign product
   * repo pushes — they always get the full gate regardless of goal type.
   *
   * Security invariant: the gate decision is bound to the ACTUAL push target
   * (repoSlug vs factoryRepoSlug) not to goal.type, so an improve-factory goal
   * tree that is accidentally (or maliciously) bound to a foreign repo still
   * receives the full gate.
   */
  prBoundary?: {
    /** GitHub `owner/repo` slug for the bound repo (e.g. `acme/factory`). */
    repoSlug: string;
    /**
     * GitHub `owner/repo` slug of the factory's own repo. When set and equal to
     * `repoSlug`, the process-clean gate narrows to ALWAYS_DANGEROUS_PATTERNS
     * (factory vocabulary is legitimate in factory-own-repo diffs). Unset means
     * "no repo is the factory repo → full gate always" (safe default).
     */
    factoryRepoSlug?: string;
    /**
     * The git remote to push to (default `origin`). Set this when the PR target
     * is a non-`origin` remote — e.g. a repo whose `origin` is GitLab but which
     * has a `github` mirror remote the PR is opened against (the AC-4 cats case).
     */
    remote?: string;
    /** The repo's default branch: what PRs are opened against and what is never pushed to. PRs default to `main` when absent. */
    defaultBranch?: string;
    /** Injectable fetch transport for tests; omit for live runs (global fetch). */
    fetchTransport?: FetchTransport;
    /**
     * Where the PR tools get their GitHub token. A job with its own credential
     * supplies a source scoped to its repo (ADR-053); absent, the tools use the
     * process's `GITHUB_TOKEN`.
     */
    gitToken?: GitTokenSource;
  };
  /**
   * Optional runtime/visual captures declared up front (ADR-042), parallel to
   * `declaredScripts`. When present, the assembly wires a worktree-pinned,
   * env-scrubbed, time-bounded, loopback-only capture runner into every leaf's
   * CheckContext, so a `{ capture }` acceptance criterion can run and be judged.
   * Absent → no capture context; a `{ capture }` criterion fails safe.
   */
  declaredCaptures?: DeclaredCaptures;
  /**
   * How a tree may reach outside the repo (ADR-058): the commission's declared
   * needs, the operator's download hosts, and the fact freshness window. Absent →
   * the web tools work as usual and every download is refused.
   */
  external?: ExternalConfig;
  /**
   * How many times the queue has had this job run, this run included. Names the
   * tree's branch apart from those of runs in other checkouts, and holds the job
   * to one pull request over all its runs. Absent when no queue runs the tree.
   */
  queueAttempt?: number;
  /** Asked before the tree starts a tool or a check. Absent when nobody can take the run's job away. */
  hold?: RunHold;
}

/**
 * The composed tree handle the engine holds for the duration of a sandboxed run:
 * the broker bound to the worktree, the full worktree descriptor (for collect /
 * preserve), and a factory that mints a per-goal CheckContext.
 */
export interface SandboxAssembly {
  /** The single broker for the whole tree, bound to the worktree root. */
  broker: ToolBroker;
  /** The full worktree descriptor for collect/preserve at tree end. */
  worktree: TreeWorktree;
  /** Push the tree's branch through the same gated tool its goals use. Absent without a PR boundary. */
  pushBranch?: (goal: Goal) => Promise<{ ok: boolean; output: string }>;
  /**
   * Manufacture the CheckContext an executing deterministic check reads, with a
   * script runner that logs `script-ran` against the EXECUTING goal's id — not
   * the tree root's. Called per leaf at the deterministic-check invocation site.
   */
  checkContextFor(goalId: string): CheckContext;
  /** The tree's dealings with the world outside the repo. */
  external: ExternalWorld;
}

/**
 * Wall-clock ceiling for factory-initiated check scripts (deterministic checks
 * and acceptance criteria). These run whole declared scripts — the full test
 * suite — unlike a model's run_script call, which is expected to scope its
 * target and keeps the runner's 30s default.
 */
const CHECK_SCRIPT_TIME_LIMIT_MS = 600_000;

/**
 * Open the tree's worktree and compose the broker, the scrubbed-env script
 * runner, and the per-goal CheckContext factory. Called once, by the tree root,
 * when a SandboxConfig is present.
 *
 * The broker's run_script tool logs each `script-ran` event against the goal
 * that calls it (ToolImpl.execute receives the goal), so a leaf running the
 * test script is honestly attributed even though the broker is tree-scoped.
 */
export async function openSandboxAssembly(
  config: SandboxConfig,
  rootGoalId: string,
  registry: Registry,
  store: EventStore,
  now: () => number = () => Date.now(),
  deadlineMs?: number,
  engineTools: readonly ToolImpl[] = [],
): Promise<SandboxAssembly> {
  // Reap stale tree worktrees before opening this run's. The default pass removes
  // only worktrees whose branch is fully merged into the current branch (their
  // commits are already in history) and never touches uncommitted salvage;
  // CORELLIA_REAP_WORKTREES=1 additionally clears clean-but-unmerged trees. Trees
  // held by a live run are never targets.
  const reapAll = process.env['CORELLIA_REAP_WORKTREES'] === '1';
  const reaped = await reapTreeWorktrees(config.repoRoot, store, { reapAll, now });
  if (reaped.reaped.length > 0 || reaped.skipped.length > 0) {
    console.log(
      `[corellia] worktree reaper: removed ${reaped.reaped.length}, kept ${reaped.skipped.length}` +
        (reaped.skipped.length > 0 ? ` (kept: ${reaped.skipped.map((s) => s.reason).join('; ')})` : ''),
    );
  }

  const { treeId, branch, root, baseSha } = await openTreeWorktree(
    config.repoRoot,
    rootGoalId,
    store,
    deadlineMs,
    config.queueAttempt,
  );

  const worktree: TreeWorktree = {
    treeId,
    branch,
    root,
    repoRoot: config.repoRoot,
    goalId: rootGoalId,
    baseSha,
  };

  // The base runner is bound to the worktree root + declared scripts, with a
  // scrubbed child env so repo scripts never inherit the factory's secrets.
  const baseRunner: ScriptRunner = endedWith(config.hold, createScriptRunner(root, config.declaredScripts, repoEnv()));

  // The broker's run_script tool logs each run against the CALLING goal's id
  // (ToolImpl.execute receives the goal). We wrap the base runner per call so
  // the 'script-ran' event carries the executing leaf's id, not the tree root.
  const runScriptImpl: ToolImpl = (() => {
    const base = runScriptTool(baseRunner);
    return {
      def: base.def,
      async execute(goal: Goal, args: Record<string, unknown>) {
        const perGoal = runScriptTool(loggingScriptRunner(store, baseRunner, goal.id, now));
        return perGoal.execute(goal, args);
      },
    };
  })();

  // run_command (ADR-016 amendment): a general worktree shell bound to the same
  // worktree root + scrubbed env as the declared-script runner, with the network/
  // push block and per-command timeout enforced inside the runner. Grant-gated
  // (repo.command) by the broker; logged per calling goal like run_script.
  // A shell can write anywhere, so each call is scope-checked after the fact
  // against the calling goal's scope (C1; see scope-watch.ts).
  const commandRunner = createCommandRunner(root, repoEnv(), config.hold?.signal);
  const runCommandImpl: ToolImpl = scopeWatchedTool(
    (() => {
      const base = runCommandTool(commandRunner);
      return {
        def: base.def,
        async execute(goal: Goal, args: Record<string, unknown>) {
          const perGoal = runCommandTool(loggingCommandRunner(store, commandRunner, goal.id, now));
          return perGoal.execute(goal, args);
        },
      };
    })(),
    root,
    store,
    now,
  );

  const fileTools = createFileTools(root);

  // ── Retrieval tools  ───────────────────────────────────────────────
  // When knowledge wiring is enabled, register the five read-only retrieval
  // ToolImpls backed by the REAL import scanner (scanImports over the worktree
  // root) and the store's knowledge projection (latest artifacts for the target
  // repoRoot). Absent the flag, the broker carries only the iteration-03 tools.
  const knowledgeTools: ToolImpl[] = config.knowledge
    ? Object.values(retrievalTools(buildRetrievalDeps(root, config.repoRoot, store)))
    : [];

  // ── PR-boundary tools (ADR-025) ────────────────────────────────────
  // When prBoundary is configured, register push_branch and open_pr for
  // goal types that hold repo.branch / repo.pr grants (open-pr).
  // The worktree root doubles as the repo root for git push; the repoSlug is
  // pre-derived from the origin URL at config time (operator-supplied).
  let prTools: ToolImpl[] = config.prBoundary
    ? [
        pushBranchTool({
          worktreeRoot: root,
          baseSha,
          branch,
          treeId,
          store,
          repoSlug: config.prBoundary.repoSlug,
          ...(config.prBoundary.factoryRepoSlug !== undefined
            ? { factoryRepoSlug: config.prBoundary.factoryRepoSlug }
            : {}),
          ...(config.prBoundary.remote !== undefined
            ? { remote: config.prBoundary.remote }
            : {}),
          ...(config.prBoundary.gitToken !== undefined
            ? { gitToken: config.prBoundary.gitToken }
            : {}),
          ...(config.prBoundary.defaultBranch !== undefined
            ? { defaultBranch: config.prBoundary.defaultBranch }
            : {}),
        }),
        reviewablePr(
          openPrTool({
            branch,
            treeId,
            repoSlug: config.prBoundary.repoSlug,
            store,
            ...(config.prBoundary.fetchTransport !== undefined
              ? { fetchTransport: config.prBoundary.fetchTransport }
              : {}),
            ...(config.prBoundary.gitToken !== undefined
              ? { gitToken: config.prBoundary.gitToken }
              : {}),
            ...(config.prBoundary.defaultBranch !== undefined
              ? { defaultBranch: config.prBoundary.defaultBranch }
              : {}),
          }),
          { worktree, rootGoalId, store },
        ),
      ]
    : [];
  if (config.queueAttempt !== undefined) {
    prTools = prTools.map((tool) => (tool.def.name === 'open_pr' ? onePerJob(tool, { rootGoalId, treeId, store }) : tool));
  }
  const pushTool = prTools.find((tool) => tool.def.name === 'push_branch');

  // ── Backlog tools (ADR-034) ────────────────────────────────────────
  // file_issue and update_issue are always registered — they write within the
  // sandbox root to docs/issues/ (and, on resolution, docs/log.md) only. Grant
  // enforcement (docs.issues.write) is handled by the broker via GRANT_TOOL_MAP;
  // the tool impls hold the backlog to its lifecycle rules.
  const issueTools = [fileIssueTool(root), updateIssueTool(root, now)];

  // ── The outside world (ADR-058) ────────────────────────────────────
  // web_fetch, web_search (only when a provider is env-configured) and
  // fetch_resource. Grant enforcement is the broker's job via GRANT_TOOL_MAP —
  // registering them here does not grant them to a type that lacks the grant.
  const external = openExternalWorld({ config: config.external, rootGoalId, store, now, worktreeRoot: root });

  const broker = new Broker({
    root,
    registry,
    store,
    tools: [
      fileTools.readFile,
      fileTools.writeFile,
      fileTools.editFile,
      fileTools.deleteFile,
      fileTools.listDir,
      fileTools.search,
      fileTools.headSha,
      runScriptImpl,
      runCommandImpl,
      ...knowledgeTools,
      ...semanticSearchTools(config.semanticIndex, { root, repoRoot: config.repoRoot }),
      ...prTools,
      ...issueTools,
      ...external.tools,
      ...engineTools,
    ],
  });

  const runScriptAtBase = createBaseScriptRunner({
    worktree,
    declaredScripts: config.declaredScripts,
    logged: (runner) => loggingScriptRunner(store, endedWith(config.hold, runner), rootGoalId, now),
    timeLimitMs: CHECK_SCRIPT_TIME_LIMIT_MS,
    now,
  });

  const checkContextFor = (goalId: string): CheckContext => {
    const perGoalRunner = loggingScriptRunner(store, baseRunner, goalId, now);
    const captures = config.declaredCaptures;
    return {
      sandboxRoot: root,
      external: external.evidence,
      // Factory-initiated verification (deterministic checks, acceptance
      // criteria) runs whole declared scripts — a full test suite, not a scoped
      // model tool call — so it gets a realistic ceiling instead of the 30s
      // run_script default sized for model-scoped runs. A 30s cap here made any
      // `{script:"test"}` acceptance criterion structurally unpassable on a repo
      // whose suite takes minutes (observed: live-tail commission run, 2026-07-01).
      runScript: (name: string): Promise<ScriptResult> =>
        perGoalRunner.run(name, undefined, CHECK_SCRIPT_TIME_LIMIT_MS),
      runScriptAtBase,
      declaredScriptNames: Object.keys(config.declaredScripts),
      commissionText: async () => {
        const root = await rootGoal(store, rootGoalId);
        return root === undefined ? '' : goalText(root);
      },
      // A capture criterion runs its declared capture through a worktree-pinned,
      // env-scrubbed, time-bounded runner (ADR-042). The render/start scripts go
      // through the same per-goal logging script runner, so a capture's subprocess
      // work is evented like any other script run.
      ...(captures !== undefined
        ? {
            declaredCaptures: captures,
            runCapture: loggingCaptureRunner(store, createCaptureRunner(root, captures, perGoalRunner), goalId, now),
          }
        : {}),
    };
  };

  return {
    broker: heldBroker(broker, config.hold),
    worktree,
    checkContextFor: (goalId) => heldChecks(checkContextFor(goalId), config.hold),
    external,
    ...(pushTool !== undefined ? { pushBranch: (goal: Goal) => pushTool.execute(goal, {}) } : {}),
  };
}

// ───────────────────────────────────────────────────────────────────────────
// LEARN-KIND READ-ONLY ASSEMBLY (F-65 A12)
// ───────────────────────────────────────────────────────────────────────────

/**
 * Build a read-only SandboxAssembly for a learn-kind ROOT goal that requires NO
 * git worktree. The broker is bound directly to `config.repoRoot` and carries
 * only read-only tools — `write_file` and `run_script` are absent, so the repo
 * is left byte-identical after the run.
 *
 * The returned `worktree` is a sentinel stub: its fields are never used because
 * the engine's `finally` block skips collect/preserve when the assembly was
 * opened via this function (guarded by the `report === undefined` check plus the
 * caller's no-worktree awareness). Do not call `collectTree` or `preserveTree`
 * on this assembly's worktree.
 *
 * When `config.knowledge` is true, the five retrieval ToolImpls (find_symbol,
 * find_exemplar, conventions_for, stack_versions, impact) are registered,
 * backed by the live import scanner over `config.repoRoot`. This matches the
 * sandboxed assembly's behaviour for learn types that hold `retrieval.api`.
 */
export function openLearnAssembly(
  config: SandboxConfig,
  rootGoalId: string,
  registry: Registry,
  store: EventStore,
): SandboxAssembly {
  const root = config.repoRoot;

  const fileTools = createFileTools(root);

  const knowledgeTools: ToolImpl[] = config.knowledge
    ? Object.values(retrievalTools(buildRetrievalDeps(root, config.repoRoot, store)))
    : [];

  // Read-only broker: writeFile and runScriptImpl are intentionally absent.
  // The web tools are registered so a research ROOT — which runs here, not under a
  // sandboxed parent — can actually fetch. web_fetch reaches OUT to public https
  // only (SSRF-vetted) and does not write the repo, so it stays within a read-only
  // learn root's posture. With no worktree there is no fetch_resource.
  const external = openExternalWorld({ config: config.external, rootGoalId, store, now: () => Date.now() });

  const broker = new Broker({
    root,
    registry,
    store,
    tools: [
      fileTools.readFile,
      fileTools.listDir,
      fileTools.search,
      fileTools.headSha,
      ...knowledgeTools,
      ...external.tools,
      ...semanticSearchTools(config.semanticIndex, { root, repoRoot: config.repoRoot }),
    ],
  });

  // Stub worktree: never used (no collect/preserve for learn-kind root runs).
  const worktree: TreeWorktree = {
    treeId: '',
    branch: '',
    root,
    repoRoot: root,
    goalId: rootGoalId,
    baseSha: '',
  };

  const checkContextFor = (_goalId: string): CheckContext => ({
    sandboxRoot: root,
    external: external.evidence,
    // runScript intentionally absent: learn roots have no sandbox worktree.
  });

  return { broker: heldBroker(broker, config.hold), worktree, checkContextFor, external };
}

// ───────────────────────────────────────────────────────────────────────────
// KNOWLEDGE / EYES WIRING
// ───────────────────────────────────────────────────────────────────────────

/**
 * The real ArchScanFn the architecture check consumes — backed by the
 * deterministic import scanner . The check passes (root, generatedAtSha);
 * we scan `root` and project scanImports' edge list onto the {from,to} ScanEdge
 * shape the check expects. The artifact's claimed SHA is advisory only here: the
 * scanner reads the live worktree, which is the ground truth the check validates
 * pointers against.
 */
export function realArchScan(root: string, _sha: string): Promise<ScanEdge[]> {
  const graph = scanImports(root);
  return Promise.resolve(graph.edges.map((e) => ({ from: e.from, to: e.to })));
}

/**
 * Build the RetrievalDeps the five retrieval tools run over: the worktree root
 * for symbol/exemplar/stack search and impact scanning, a scanImports-backed
 * `scan` adapted to the retrieval graph shape, and a `knowledge` query for the
 * latest artifacts filed under the TARGET repo.
 */
function buildRetrievalDeps(
  worktreeRoot: string,
  targetRepoRoot: string,
  store: EventStore,
): RetrievalDeps {
  return {
    repoRoot: worktreeRoot,
    scan: async (root: string) => {
      const graph = scanImports(root);
      // Adapt scanImports' edge-list to retrieval's adjacency-map ImportGraph.
      const edges: Record<string, string[]> = {};
      for (const e of graph.edges) {
        (edges[e.from] ??= []).push(e.to);
      }
      return { edges, scannedAtSha: graph.scannedAtSha };
    },
    knowledge: () => filedArtifacts(store, knowledgeKey(targetRepoRoot)),
  };
}

/**
 * The per-category self-validation map (checks). The architecture check
 * is bound to the REAL scanImports-backed ArchScanFn — replacing the no-op
 * scanner that starter-types registers (see {@link rebindKnowledgeScan}).
 */
function categoryCheck(category: KnowledgeCategory, scanFn: ArchScanFn): DeterministicCheck {
  switch (category) {
    case 'architecture':
      return architectureCheck(scanFn);
    case 'stack':
      return stackCheck();
    case 'conventions':
      return conventionsCheck();
    case 'test-scaffold':
      return testScaffoldCheck();
    case 'deps':
      return depsCheck();
    case 'credentials':
      return credentialsCheck();
    case 'design-system':
      return designSystemCheck();
    default:
      // Unreachable for a well-typed KnowledgeCategory (all seven now validate).
      // The map-repo dispatcher is the total-switch guard; mirror it here.
      return mapRepoCheck(scanFn);
  }
}

/**
 * Default comprehension minting: a single map-repo ChildPlan per missing
 * category and a deep-dive-region ChildPlan per missing region, with sane
 * read-only budgets/scopes and no inter-dependencies (the engine injects them as
 * dependencies of the existing children and strips dependsOn itself). Exposed so
 * the live script and convergence test share one minting policy.
 */
export function defaultMintComprehension(missing: MissingRequirement[]): ChildPlan[] {
  const plans: ChildPlan[] = [];
  // Dedup: one map-repo per category, one deep-dive per region — a category and
  // a region can each be reported more than once (e.g. the same region surfaced
  // by both the parent and a child scope). Minting a child twice for the same
  // unit would only waste budget and risk a localId collision.
  const seenCategories = new Set<string>();
  const seenRegions = new Set<string>();
  for (const m of missing) {
    if (m.region !== undefined) {
      const region = m.region;
      if (seenRegions.has(region)) continue;
      seenRegions.add(region);
      plans.push({
        localId: `dive-${region.replace(/[^a-zA-Z0-9]+/g, '-')}`,
        type: 'deep-dive-region',
        title: `Deep-dive region ${region}`,
        spec: { region, reason: m.reason },
        scope: [region],
        budgetShare: 0.1,
        dependsOn: [],
      });
    } else {
      if (seenCategories.has(m.category)) continue;
      seenCategories.add(m.category);
      plans.push({
        localId: `map-${m.category}`,
        type: 'map-repo',
        title: `Map repo: ${m.category}`,
        spec: { category: m.category, reason: m.reason },
        scope: [],
        budgetShare: 0.1,
        dependsOn: [],
      });
    }
  }
  return plans;
}

/**
 * Parse a learn-leaf artifact and persist it via write helpers. map-repo
 * leaves emit a KnowledgeArtifact JSON in artifact.text → knowledge-written;
 * deep-dive-region leaves emit a RegionFacts JSON → knowledge-facts-written.
 *
 * A non-learn goal type, a non-text artifact, malformed JSON, or a shape that
 * matches neither known producer is a silent no-op: persistence never blocks an
 * already-passing leaf (the deterministic gate already validated the shape).
 *
 * Which repo it is about, at which commit, and which region a dive was sent to are
 * facts about the run, so they replace whatever the model wrote for them. With no
 * worktree there was no repo to learn about, and nothing is recorded.
 */
async function persistLearnArtifact(
  store: EventStore,
  registry: Registry,
  goal: Goal,
  artifact: Artifact,
  worktree: Pick<TreeWorktree, 'repoRoot' | 'root'> | undefined,
): Promise<void> {
  if (worktree === undefined || !registry.has(goal.type)) return;
  const def = registry.get(goal.type);
  if (def.kind !== 'learn') return;
  const payload = extractArtifactPayload(artifact);
  if (payload === null || payload.length === 0) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return;
  }
  if (typeof parsed !== 'object' || parsed === null) return;
  const obj = parsed as Record<string, unknown>;

  // RegionFacts: has region + facts array.
  if (typeof obj['region'] === 'string' && Array.isArray(obj['facts'])) {
    const region = diveRegion(goal) ?? obj['region'];
    const at = learnedAt(worktree, [region, ...anchoredPaths(obj['facts'] as RegionFacts['facts'])]);
    const facts = obj['facts'].map((fact: object) => ({ ...fact, sha: at.generatedAtSha }));
    await writeRegionFacts(store, goal.id, { ...obj, ...at, region, facts } as unknown as RegionFacts);
    return;
  }
  // KnowledgeArtifact: has category + pointers array + summary. One part of a map
  // that was split up is the parent's to merge: filed by itself, it would be read
  // as the map of the whole repo.
  if (typeof obj['category'] === 'string' && Array.isArray(obj['pointers']) && !isPartOfMap(goal)) {
    await writeKnowledge(store, goal.id, { ...obj, ...learnedAt(worktree, WHOLE_REPO) } as unknown as KnowledgeArtifact);
    return;
  }
}

/** The region a dive was sent to, spelled as the coverage gate asks for it. */
function diveRegion(goal: Goal): string | undefined {
  const [region, ...others] = goal.scope;
  return goal.type === 'deep-dive-region' && others.length === 0 ? region?.replace(/\/$/, '') : undefined;
}

function isPartOfMap(goal: Goal): boolean {
  return goal.type === 'map-repo' && goal.parentId !== null && goal.scope.length > 0;
}

/** Records what learn goals learn on `store`, filed under the repo their tree works on. */
export function learnedRecorder(store: EventStore, registry: Registry): RecordLearned {
  return (goal, artifact, worktree) => persistLearnArtifact(store, registry, goal, artifact, worktree);
}

/** A map may point anywhere, so a change anywhere may be in it. */
const WHOLE_REPO = [''];

/** Where something was learned by reading `read`: the repo to file it under, the checkout, and the commit that was at. */
function learnedAt(
  { repoRoot, root }: Pick<TreeWorktree, 'repoRoot' | 'root'>,
  read: readonly string[],
): Required<Pick<KnowledgeArtifact, 'repo' | 'repoRoot' | 'generatedAtSha'>> {
  return { repo: knowledgeKey(repoRoot), repoRoot, generatedAtSha: commitRead(root, read) };
}

/**
 * The composed knowledge wiring the engine's coverage gate + checkpoint consume,
 * built over the REAL parts: what `store` holds under the repo's name, git HEAD,
 * per-category self-validation (architecture bound to the real scanImports
 * ArchScanFn), default comprehension minting, and the event-store-backed persist
 * hook. It speaks for the one checkout in `config`: pass the result as
 * EngineOptions.knowledge for an engine that has one, or bind it with each job.
 */
export function assembleKnowledgeWiring(
  config: SandboxConfig,
  store: EventStore,
  registry: Registry,
): EngineKnowledge {
  const scanFn: ArchScanFn = realArchScan;
  return {
    query: (repoRoot) => coverageKnowledge(store, knowledgeKey(repoRoot), repoRoot),
    headSha: async (repoRoot: string): Promise<string> => gitHeadSha(repoRoot),
    validate: async (artifact: KnowledgeArtifact): Promise<boolean> => {
      // The engine's checkpoint hands a stub with empty pointers (it only carries
      // category + sha from the coverage projection). Read the full latest artifact
      // of this category back from the store, so self-validation runs against the
      // real pointers/anchors the producer emitted, in the checkout in hand.
      const filed = await filedArtifacts(store, knowledgeKey(config.repoRoot));
      const full = filed.find((candidate) => candidate.category === artifact.category) ?? artifact;
      const check = categoryCheck(full.category, scanFn);
      const ctx: CheckContext = { sandboxRoot: config.repoRoot };
      const result = await check.run(
        { id: 'validate', type: 'map-repo' } as unknown as Goal,
        { kind: 'text', text: JSON.stringify(full) },
        ctx,
      );
      return result.ok;
    },
    mintComprehension: defaultMintComprehension,
    persist: learnedRecorder(store, registry),
    factsForRegions: async (repoRoot, scope) => {
      // The dive→build handoff (ADR-040): the full anchored claims, not the
      // existence-only CoverageRegionFact `query` returns, for any dived region
      // overlapping `scope`. A dive of `src/engine` is relevant to a builder scoped
      // to `src/engine/foo.ts`, and vice versa.
      const filed = await filedRegionFacts(store, knowledgeKey(repoRoot), repoRoot);
      return filed.filter(({ region }) => scope.length === 0 || scope.some((entry) => pathsOverlap(region, entry)));
    },
    regionExists: (repoRoot: string, region: string): boolean => {
      // ADR-029 Decision 2 relevance signal: a region exists if its path is
      // present in the working tree. An empty region (whole-repo intent) is the
      // repo itself; a region resolving outside repoRoot is not part of it.
      if (region === '') return true;
      const abs = isAbsolute(region) ? region : join(repoRoot, region);
      return existsSync(abs);
    },
  };
}

/**
 * Replace the no-op architecture scanner that `starterTypes()` registers
 * (map-repo's `mapRepoCheck(async () => [])`) with the REAL scanImports-backed
 * ArchScanFn, returning a fresh GoalTypeDef list (the originals are untouched).
 *
 * Registry-rebind choice (review finding): rather than mutate the contract or
 * the engine's gate, the assembly rebuilds the goal-type table so map-repo's
 * deterministic gate validates artifact pointers against the live import graph.
 * The composition root passes the rebound types to its registry.
 */
export function rebindKnowledgeScan(types: GoalTypeDef[]): GoalTypeDef[] {
  return types.map((t) => {
    if (t.name === 'map-repo') {
      return {
        ...t,
        deterministic: t.deterministic.map((c) =>
          c.name === 'knowledge:map-repo' ? mapRepoCheck(realArchScan) : c,
        ),
      };
    }
    return t;
  });
}
