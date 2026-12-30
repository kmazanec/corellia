/**
 * Engine selection for the single-process daemon (ADR-026), and the pieces it
 * shares with the queue worker, whose engine is in `job-engine.ts`. Environment
 * decides it: a simulated engine for model-free runs, the live engine when an
 * API key is set, and otherwise a null engine that rejects every run so a
 * keyless process still starts and serves its surfaces.
 */

import type { EventStore } from '../contract/events.js';
import type { PatternStore } from '../contract/pattern.js';
import { buildSimulatedEngine } from '../dev/simulated-engine.js';
import type { SandboxConfig } from '../engine/assembly.js';
import type { Engine } from '../engine/engine.js';
import { buildDeclaredScripts, learnsRepoFirst, sharedStoreBeside } from './config.js';
import { buildLiveEngine, deriveRepoSlug } from './live-engine.js';

export interface EngineDeps {
  store: EventStore;
  patterns: PatternStore;
}

/**
 * A stub engine used when OPENROUTER_API_KEY is absent.
 *
 * For the daemon's keyless smoke/healthcheck path (docker compose up without
 * a real API key) this prevents the process from crashing at startup.
 * The stub rejects every run immediately so commissioned intents do not silently
 * succeed without a real brain.
 *
 * When OPENROUTER_API_KEY IS present, buildLiveEngine() is used instead and this
 * stub is never constructed.
 */
function buildNullEngine(): Engine {
  return {
    run: (_goal: unknown) =>
      Promise.reject(
        new Error(
          'No engine configured — set OPENROUTER_API_KEY to enable live commission delivery',
        ),
      ),
  } as unknown as Engine;
}

/** The simulated engine when `CORELLIA_ENGINE=simulated` asks for it, else null. */
export function selectSimulatedEngine(store: EventStore): Engine | null {
  if (process.env['CORELLIA_ENGINE'] !== 'simulated') return null;
  const stepMs = Number(process.env['CORELLIA_SIM_STEP_MS'] ?? 400);
  console.log(`[engine] simulated engine — no model; sample runs play into the log every ${stepMs} ms`);
  return buildSimulatedEngine({ store, stepMs });
}

/**
 * The sandbox a live tree runs in: the checkout at `repoRoot`, the operator's
 * declared scripts, and the PR boundary when the repo is known on GitHub.
 *
 * FACTORY_REPO_SLUG names the factory's own repo. When it equals the push
 * target, the process-clean gate narrows to ALWAYS_DANGEROUS_PATTERNS only
 * (factory vocabulary is permitted in factory-own-repo diffs). Unset, no repo
 * is the factory's and the full gate always applies: do NOT set it unless this
 * process is corellia pushing to its own repo.
 */
export function liveSandbox(repoRoot: string, repoSlug = deriveRepoSlug(repoRoot)): SandboxConfig {
  const factoryRepoSlug = process.env['FACTORY_REPO_SLUG'];
  return {
    repoRoot,
    declaredScripts: buildDeclaredScripts(),
    ...(repoSlug
      ? { prBoundary: { repoSlug, ...(factoryRepoSlug !== undefined ? { factoryRepoSlug } : {}) } }
      : {}),
  };
}

/**
 * Select the engine based on environment:
 *   - CORELLIA_ENGINE=simulated  → buildSimulatedEngine() (no model; sample runs)
 *   - OPENROUTER_API_KEY present → buildLiveEngine() (real LLM delivery, AC-3)
 *   - OPENROUTER_API_KEY absent  → buildNullEngine() (keyless smoke/healthcheck path)
 *
 * The repo root for the live engine is CORELLIA_REPO_ROOT (default: cwd).
 * If the repo root is not a git repository, the daemon logs a warning and falls
 * back to the null engine rather than crashing — the HTTP surface stays up.
 */
export function selectEngine({ store, patterns }: EngineDeps): Engine {
  const simulated = selectSimulatedEngine(store);
  if (simulated) return simulated;

  if (!process.env['OPENROUTER_API_KEY']) {
    console.log('[engine]: null engine — commissions will be rejected; set OPENROUTER_API_KEY to enable delivery');
    return buildNullEngine();
  }

  try {
    const sandbox = liveSandbox(process.env['CORELLIA_REPO_ROOT'] ?? process.cwd());
    const engine = buildLiveEngine({
      store,
      sharedStore: sharedStoreBeside(store),
      sandbox,
      goldenCapture: true,
      patterns,
      knowledge: learnsRepoFirst(),
    });
    console.log('[engine]: live engine — commissions will be processed via OpenRouter');
    logKnowledge(learnsRepoFirst());
    logSandbox(sandbox);
    return engine;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[engine]: failed to build live engine (${msg}); falling back to null engine`);
    return buildNullEngine();
  }
}

/** Say at start whether a live engine maps a repo it does not know. */
export function logKnowledge(on: boolean): void {
  console.log(
    on
      ? '[engine]: repo knowledge on — the first work in a part of a repo maps it, and later work reuses the map'
      : '[engine]: repo knowledge off (CORELLIA_KNOWLEDGE) — work is planned without maps of the repo',
  );
}

/** Say at start what a live engine's trees may run and where they may push. */
export function logSandbox(sandbox: SandboxConfig): void {
  const scriptNames = Object.keys(sandbox.declaredScripts);
  console.log(
    scriptNames.length > 0
      ? `[engine]: default declared scripts: ${scriptNames.join(', ')} (commissions may declare more)`
      : '[engine]: no default declared scripts — only commission-declared scripts are runnable',
  );
  console.log('[engine] flywheel: split-memo pattern store wired — recurring splits memoize');
  if (sandbox.prBoundary === undefined) {
    console.log('[engine]: no GitHub remote detected; push_branch/open_pr will not be available');
    return;
  }
  const { repoSlug, factoryRepoSlug } = sandbox.prBoundary;
  console.log(`[engine]: target repo slug: ${repoSlug}`);
  console.log(
    factoryRepoSlug
      ? `[engine]: factory repo slug: ${factoryRepoSlug} (process-clean gate narrowed for own-repo pushes)`
      : '[engine]: FACTORY_REPO_SLUG unset → full process-clean gate for all pushes',
  );
}
