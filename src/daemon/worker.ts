/**
 * The queue worker entrypoint (ADR-051): one process, one job at a time,
 * claimed from the shared Postgres queue. Run as many as the machine (or the
 * fleet) has room for; the control plane commissions and answers jobs, and
 * every worker's events land in the one shared log.
 *
 * A worker either builds in one checkout somebody made, or keeps clones of its
 * own and serves any registered repo (ADR-064); see worker-config.ts.
 *
 * Environment:
 *   DATABASE_URL           the shared Postgres (required: the queue lives there)
 *   CORELLIA_REPO_ROOT     the checkout this worker builds in (default: cwd)
 *   CORELLIA_WORKSPACE_ROOT  instead: the directory it keeps its clones under
 *   CORELLIA_WORKER_REPOS  comma-separated repo keys it serves. Default with a
 *                          checkout: its GitHub slug, else its directory name.
 *                          Default with clones: `*`, every registered repo
 *   CORELLIA_WORKER_ORGS   with clones: the GitHub owners whose repos may share
 *                          this worker, or `*` for any
 *   CORELLIA_WORKSPACE_MAX_CLONES, CORELLIA_WORKSPACE_MIN_FREE_GB  with clones:
 *                          how many to keep (20), and the disk to leave free (5)
 *   CORELLIA_WORKER_ID     stable worker id (default: <hostname>-<pid>)
 *   CORELLIA_WORKER_POLL_MS  idle poll period (default 2000)
 *   CORELLIA_ENGINE=simulated  run sample trees instead of a model (development)
 *   CORELLIA_SECRET_KEY    opens the org keys and App key the console stored
 *   GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY  the GitHub App, when it was not
 *                          created in the console; these win over the stored one
 *   FACTORY_REPO_SLUG, STANDING_*  the improvement loop — see improvement-loop.ts
 *   plus the engine's own settings (OPENROUTER_API_KEY, …) — see job-engine.ts
 *
 * A job that belongs to an org runs on that org's model key and a GitHub token
 * for its own repo (ADR-053). A job that belongs to none runs on this
 * environment's OPENROUTER_API_KEY and GITHUB_TOKEN. Once the stores are open
 * the secrets are taken out of `process.env`: code here gets them from `host`.
 *
 * SIGTERM/SIGINT: stop claiming, preserve the job in hand's worktree
 * (ADR-026 preserve-don't-await), record the job `interrupted`, deregister, exit.
 * A job whose checkout is still being made goes back to the queue.
 *
 * Invocation: `npm run worker` (npx tsx src/daemon/worker.ts)
 */

import { hostname } from 'node:os';
import { join } from 'node:path';

import { houseModelKeys } from '../brains/model-env.js';
import type { PatternStore } from '../contract/pattern.js';
import { CredentialedLink } from '../credentials/credentialed-link.js';
import { hostAppKey } from '../credentials/host-app-key.js';
import { PgCredentialProvider } from '../credentials/pg-credential-provider.js';
import { secretBoxFromEnv } from '../credentials/secret-box.js';
import { loadDotEnv } from '../env.js';
import { openPool } from '../substrate/pg-pool.js';
import { registeredDefaultBranch, registeredSlugs } from '../substrate/pg-repo-registry.js';
import { PgWorkerLink } from '../substrate/pg-worker-link.js';
import { RepoPatternStore } from '../substrate/repo-pattern-store.js';
import { ManagedWorkspaces } from '../workspace/managed-workspaces.js';
import { OrgMemoryStore } from '../workspace/org-memory.js';
import { buildPatternStore, buildStandingEnvelope, buildStandingPeriodMs, buildStore } from './config.js';
import { withholdSecrets } from './host-secrets.js';
import { openImprovementLoop } from './improvement-loop.js';
import { selectJobEngine } from './job-engine.js';
import { managedRuns, pinnedRuns, type JobRunDeps, type ManagedRunDeps } from './job-runs.js';
import { deriveRepoSlug } from './live-engine.js';
import { preserveInFlight } from './preserve.js';
import { readWorkerConfig, reposToServe, type ManagedConfig, type PinnedConfig } from './worker-config.js';
import { WorkerLoop } from './worker-loop.js';

loadDotEnv();

const dbUrl = process.env['DATABASE_URL'];
const { store, close: closeStore, pg: eventLog } = buildStore();
if (!dbUrl || !eventLog) {
  console.error('DATABASE_URL is required — the job queue lives in the shared Postgres');
  process.exit(1);
}

// An empty value counts as unset: compose passes `${VAR:-}` through as "".
const env = (name: string): string | undefined => process.env[name] || undefined;

const config = readConfig();
const workerId = env('CORELLIA_WORKER_ID') ?? `${hostname()}-${process.pid}`;
const pollMs = Number(env('CORELLIA_WORKER_POLL_MS') ?? 2_000);
const log = (line: string): void => console.log(`[worker ${workerId}] ${line}`);

const pool = openPool(dbUrl);
const queue = new PgWorkerLink(pool);
/** Aborted on the way out, to stop a clone or an install part-way. */
const leaving = new AbortController();
let loop: WorkerLoop | undefined;
let closePatterns: () => Promise<void> = async () => {};

async function start(): Promise<void> {
  await eventLog!.ensureSchema();
  await queue.ensureSchema();
  const { patterns, close } = await buildPatternStore(store);
  closePatterns = close;

  const host = withholdSecrets();
  const provider = new PgCredentialProvider({
    pool,
    box: secretBoxFromEnv(host),
    hostAppKey: hostAppKey(host),
    houseKeys: houseModelKeys(host),
  });
  const managed = config.kind === 'managed' ? await openManaged(config, patterns) : null;
  const jobs = selectJobEngine({
    store,
    host,
    gitFor: (job) => provider.gitFor(job),
    ...(managed ? { patterns: managed.patterns, sharedStore: managed.memory } : { patterns }),
    workspace: config.kind === 'pinned' ? { repoRoot: config.repoRoot } : null,
  });
  const credentialed = new CredentialedLink({
    link: queue,
    provider,
    recordKeySource: (jobId, worker, source) => queue.recordKeySource(jobId, worker, source),
    log,
  });

  const mintImprovement = await openImprovementLoop({
    queue,
    store,
    factoryRepo: env('FACTORY_REPO_SLUG'),
    envelope: buildStandingEnvelope(),
    periodMs: buildStandingPeriodMs(),
    currentJob: () => loop?.current ?? null,
  });
  const runs = { jobs, store, log: eventLog!, mintImprovement };
  const where = config.kind === 'pinned' ? config.repoRoot : config.root;
  loop = new WorkerLoop({
    id: workerId,
    repos: config.kind === 'pinned' ? config.repos : async () => reposToServe(config.serves, await registeredSlugs(pool)),
    host: hostname(),
    link: jobs.usesCredentials ? credentialed : queue,
    // A simulated run touches no files, so it needs no clone.
    openJob: managed && jobs.usesCredentials ? managedRuns({ ...runs, ...managed }) : pinnedRuns(where, runs),
    store,
    stamp: eventLog!,
    pollMs,
    log,
  });
  await loop.start();
  log(`building in ${where}; polling every ${pollMs} ms`);
}

/** The worker's kind and settings, or an exit that says which setting is wrong. */
function readConfig(): PinnedConfig | ManagedConfig {
  try {
    return readWorkerConfig(process.env, process.cwd(), deriveRepoSlug);
  } catch (err) {
    console.error(`[worker] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

/** What a worker that keeps its own clones has besides the queue and the log. */
async function openManaged({ root, limits }: ManagedConfig, patterns: PatternStore): Promise<Omit<ManagedRunDeps, keyof JobRunDeps>> {
  const workspaces = new ManagedWorkspaces({ root, limits, log, signal: leaving.signal });
  await workspaces.start();
  return {
    workspaces,
    defaultBranchOf: (repo) => registeredDefaultBranch(pool, repo),
    patterns: new RepoPatternStore(patterns),
    memory: new OrgMemoryStore(join(root, 'memory')),
  };
}

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`${signal} — leaving the queue`);
  const job = loop?.current;
  const repoRoot = loop?.repoRoot;
  if (job && repoRoot) await preserveInFlight([job.id], repoRoot, store, `${signal}: worker shutting down`);
  try {
    await loop?.leave('worker shut down; worktree preserved');
  } catch (err) {
    console.error(`[worker ${workerId}] could not record the interruption:`, err);
  }
  leaving.abort();
  await Promise.allSettled([closePatterns(), pool.end(), closeStore()]);
  process.exit(0);
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => void shutdown(signal));
}

start().catch((err) => {
  console.error(`[worker ${workerId}] startup error:`, err);
  process.exit(1);
});
