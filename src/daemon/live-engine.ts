/**
 * Live Engine builder for the daemon (F-67 Chunk 1).
 *
 * Replaces buildNullEngine() in daemon.ts for live commission processing.
 * This module is imported by the live harness scripts (live-self.ts,
 * live-foreign.ts, live-foreign-eyes.ts) and could be used to launch the
 * daemon with a real Engine instead of the null stub.
 *
 * The null stub in daemon.ts is kept as-is (it rejects every run immediately
 * with a helpful error) so that `docker compose up` + smoke tests continue to
 * work for the HTTP/webhook surface without requiring a real LLM API key at
 * container start time. For live commission processing, a live entrypoint
 * or one of the harness scripts wires buildLiveEngine() instead.
 *
 * Wiring details:
 *   - LlmBrain via OpenRouter (OPENROUTER_API_KEY required).
 *   - Standard starter types with knowledge-scan rebind for learn goals.
 *   - InMemoryEventStore (JSONL or Pg substrate is the daemon's concern;
 *     the live harness scripts supply their own store).
 *   - SandboxConfig.prBoundary: supply repoSlug when open_pr tools are needed
 *     (the open-pr goal type); omit for runs that never open a PR.
 *   - Knowledge wiring: optional (ADR-065).
 *   - semantic_search: only when CORELLIA_EMBEDDINGS_MODEL is set (ADR-057).
 *
 * @module daemon/live-engine
 */

import { Engine } from '../engine/engine.js';
import { LlmBrain } from '../brains/llm.js';
import { houseModelKeys } from '../brains/model-env.js';
import { openRouterConfig } from '../brains/openrouter.js';
import type { Brain } from '../contract/brain.js';
import { createRegistry } from '../library/registry.js';
import { starterTypes } from '../library/starter-types.js';
import {
  assembleKnowledgeWiring,
  learnedRecorder,
  rebindKnowledgeScan,
  type SandboxConfig,
} from '../engine/assembly.js';
import { watchKeys } from '../credentials/watched-keys.js';
import type { JobBinding } from '../engine/options.js';
import { memoryViewOver } from '../memory/ledger.js';
import { buildExternalAccess, buildSharedStore } from './config.js';
import { semanticSearchFromEnv } from './semantic-search.js';
import type { EventStore } from '../contract/events.js';
import type { GoalTypeDef } from '../contract/goal-type.js';
import type { PatternStore } from '../contract/pattern.js';
import type { FetchTransport } from '../engine/pr-tools.js';
import { extractRepoSlug } from '../engine/pr-tools.js';
import { execFileSync } from 'node:child_process';

// ── Registry (shared across builds) ───────────────────────────────────────────

/**
 * Build the goal-type registry with knowledge-scan rebound for live runs.
 * The starter types' map-repo check is rebound to the real scanImports-backed
 * ArchScanFn so architecture validation runs against the live import graph.
 */
export function buildLiveRegistry() {
  const types = rebindKnowledgeScan(starterTypes());
  return { registry: createRegistry(types), types };
}

// ── Brain ──────────────────────────────────────────────────────────────────────

/**
 * The brain a live engine thinks with, on the model keys and settings in `env`.
 *
 * @throws If OPENROUTER_API_KEY is missing from `env`.
 */
export function buildLiveBrain(env: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch): Brain {
  const { types } = buildLiveRegistry();
  // The names a split may use for its children. Judges are left out: the engine
  // runs them at the edges, never as goals.
  const childTypes = types.filter((t) => t.kind !== 'judge').map((t) => t.name);
  return new LlmBrain(
    { ...openRouterConfig(env), ...(fetchImpl !== undefined ? { fetchImpl } : {}) },
    childTypes,
  );
}

/** The operator's own brain, for one run: a key they have since replaced or topped up is tried again by the next. */
function operatorRun(): JobBinding {
  const keys = watchKeys(houseModelKeys(process.env), 'factory');
  return { brain: buildLiveBrain(process.env, keys.fetch), refusal: keys.refusal };
}

// ── Options ────────────────────────────────────────────────────────────────────

export interface LiveEngineOptions {
  /** The EventStore the engine appends events to. */
  store: EventStore;
  /**
   * The shared type/global memory store (ADR-049) — the home of the compounding
   * layers, which outlives any one project's log. Defaults to `buildSharedStore()`
   * (env-configured, a shared sibling of the per-project logs). Retrieval unions
   * this store's type/global layers with the per-project store's project layer,
   * and the promote edge routes type/global writes here. Supply an explicit store
   * (e.g. an InMemoryEventStore) in tests; omit for the env-configured default.
   */
  sharedStore?: EventStore;
  /** SandboxConfig for the target repo. Must include repoRoot. */
  sandbox: SandboxConfig;
  /** The brain to think with; defaults to {@link buildLiveBrain} on the process environment. */
  brain?: Brain;
  /**
   * When true, enable the knowledge COVERAGE GATE over the checkout in `sandbox`:
   * a split waits for a map of what it does not know about the repo. An engine
   * whose checkout changes with each job is given its gate with the job instead
   * (`Engine.bindJob`). What a learn goal learns is recorded either way.
   *
   * Note this is the gate only. The five read-only retrieval TOOLS (find_symbol,
   * find_exemplar, conventions_for, stack_versions, impact) are a per-leaf
   * capability — always registered in the broker regardless of this flag — so any
   * leaf whose type grants `retrieval.api` can use them. The broker still
   * grant-checks each call, so registering them is harmless for leaves without the
   * grant. (Keeping tool availability tied to this gate flag is the footgun that
   * left author-acceptance-criteria with every retrieval call refused.)
   */
  knowledge?: boolean;
  /**
   * When true, accrue golden candidates at every judge verdict (ADR-024).
   * Enable for all live production runs.
   */
  goldenCapture?: boolean;
  /**
   * Injectable fetch transport for the GitHub REST path (open_pr). Omit to
   * use the real global fetch. Supply a stub in operator-run integration tests.
   */
  fetchTransport?: FetchTransport;
  /**
   * The split-memo pattern store (the flywheel). When supplied, the decide path
   * shows the brain the split that has worked for goals of this shape, holds it to
   * a signed one, and counts how each tree's splits ended. Omit to disable the
   * flywheel (every split is derived fresh). The daemon supplies buildPatternStore().
   */
  patterns?: PatternStore;
}

/**
 * A sandbox with the tools every live tree has: the read-only retrieval tools,
 * and the outside world as the operator's environment allows it. The tools are a
 * per-leaf capability, grant-checked on each call, so having them is not the
 * coverage gate, which {@link LiveEngineOptions.knowledge} turns on.
 */
export function withLiveTools(sandbox: SandboxConfig): SandboxConfig {
  return { ...sandbox, knowledge: true, external: { ...buildExternalAccess(), ...sandbox.external } };
}

// ── Builder ────────────────────────────────────────────────────────────────────

/**
 * Build a fully assembled live Engine for a target repo.
 *
 * Call this from live harness scripts and from a live daemon entrypoint that
 * needs real LLM processing. The result is a fully wired Engine that:
 *
 *   1. Uses LlmBrain via OpenRouter (OPENROUTER_API_KEY must be set), unless
 *      given a brain.
 *   2. Opens git worktrees under targetRepo/.corellia/worktrees/ for sandboxed runs.
 *   3. Registers push_branch + open_pr when prBoundary is configured.
 *   4. Optionally enables the knowledge coverage gate.
 *   5. Captures golden candidates for judge improvement (ADR-024).
 *
 * For the daemon's null stub replacement, see daemon.ts's buildNullEngine()
 * comment — this builder is the intended production replacement.
 *
 * @throws If no brain is given and OPENROUTER_API_KEY is missing from the environment.
 */
export function buildLiveEngine(opts: LiveEngineOptions): Engine {
  const { registry } = buildLiveRegistry();
  const brain = opts.brain ?? buildLiveBrain();

  // The shared store holds the compounding type/global layers (ADR-049); the
  // per-project store holds the project layer. Retrieval reads both, so a child
  // sees this repo's project memory plus its goal-type's type namespace and the
  // global layer, each labeled with its layer and provenance.
  const sharedStore = opts.sharedStore ?? buildSharedStore().store;
  const memory = memoryViewOver([opts.store, sharedStore]);

  const engineOpts = {
    registry,
    brain,
    store: opts.store,
    sharedStore,
    memory,
    sandbox: withLiveTools({
      // Whoever brings the brain holds the model keys, and so brings the index too.
      ...(opts.brain === undefined
        ? semanticSearchFromEnv(opts.sandbox.repoRoot, deriveRepoSlug(opts.sandbox.repoRoot))
        : {}),
      ...opts.sandbox,
    }),
    goldenCapture: opts.goldenCapture ?? true,
    recordLearned: learnedRecorder(opts.store, registry),
    ...(opts.brain === undefined ? { bindRun: operatorRun } : {}),
    ...(opts.patterns !== undefined ? { patterns: opts.patterns } : {}),
  };

  if (opts.knowledge) {
    return new Engine({
      ...engineOpts,
      knowledge: assembleKnowledgeWiring(opts.sandbox, opts.store, registry),
    });
  }

  return new Engine(engineOpts);
}

// ── Helpers for live scripts ───────────────────────────────────────────────────

/**
 * Derive the GitHub owner/repo slug from a named remote's URL (default `origin`)
 * of a local repo. Used by live scripts to populate prBoundary.repoSlug without
 * hardcoding. Pass a non-`origin` remote when the GitHub PR target is a mirror
 * remote (e.g. cats: `origin` is GitLab, `github` is the GitHub mirror).
 *
 * Returns null if the named remote's URL is not a recognized GitHub URL.
 */
export function deriveRepoSlug(repoRoot: string, remote = 'origin'): string | null {
  try {
    const url = execFileSync('git', ['-C', repoRoot, 'remote', 'get-url', remote], {
      stdio: 'pipe',
      encoding: 'utf-8',
    }).trim();
    return extractRepoSlug(url);
  } catch {
    return null;
  }
}

/**
 * Check that a directory is a git repo (has a .git entry or is a worktree).
 */
export function assertGitRepo(path: string, label: string): void {
  try {
    execFileSync('git', ['-C', path, 'rev-parse', '--git-dir'], { stdio: 'pipe' });
  } catch {
    throw new Error(`${label}: "${path}" is not a git repository. A git repo is required.`);
  }
}

/**
 * Fail fast with a clear message if a required environment variable is absent.
 */
export function requireEnv(name: string): string {
  const val = process.env[name];
  if (!val) {
    throw new Error(
      `Missing required environment variable: ${name}\n` +
      `Set it in your shell or in .env before running this harness.`,
    );
  }
  return val;
}
