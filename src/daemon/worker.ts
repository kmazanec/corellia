/**
 * The queue worker entrypoint (ADR-051): one process, one job at a time,
 * claimed from the shared Postgres queue. Run as many as the machine (or the
 * fleet) has room for; the control plane commissions and answers jobs, and
 * every worker's events land in the one shared log.
 *
 * Environment:
 *   DATABASE_URL           the shared Postgres (required: the queue lives there)
 *   CORELLIA_REPO_ROOT     the repo this worker builds in (default: cwd)
 *   CORELLIA_WORKER_REPOS  comma-separated repo keys it serves (default: the
 *                          repo root's GitHub slug, else its directory name)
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
 *
 * Invocation: `npm run worker` (npx tsx src/daemon/worker.ts)
 */

import { hostname } from 'node:os';
import { basename, resolve } from 'node:path';

import pg from 'pg';

import { houseModelKeys } from '../brains/model-env.js';
import { CredentialedLink } from '../credentials/credentialed-link.js';
import { hostAppKey } from '../credentials/host-app-key.js';
import { PgCredentialProvider } from '../credentials/pg-credential-provider.js';
import { secretBoxFromEnv } from '../credentials/secret-box.js';
import { loadDotEnv } from '../env.js';
import { Listener } from '../listener/listener.js';
import { PgWorkerLink } from '../substrate/pg-worker-link.js';
import { buildPatternStore, buildStandingEnvelope, buildStandingPeriodMs, buildStore } from './config.js';
import { withholdSecrets } from './host-secrets.js';
import { openImprovementLoop } from './improvement-loop.js';
import { selectJobEngine } from './job-engine.js';
import { deriveRepoSlug } from './live-engine.js';
import { preserveInFlight } from './preserve.js';
import { WorkerLoop } from './worker-loop.js';

loadDotEnv();

const dbUrl = process.env['DATABASE_URL'];
if (!dbUrl) {
  console.error('DATABASE_URL is required — the job queue lives in the shared Postgres');
  process.exit(1);
}

// An empty value counts as unset: compose passes `${VAR:-}` through as "".
const env = (name: string): string | undefined => process.env[name] || undefined;

const repoRoot = resolve(env('CORELLIA_REPO_ROOT') ?? process.cwd());
const repos = (env('CORELLIA_WORKER_REPOS') ?? deriveRepoSlug(repoRoot) ?? basename(repoRoot))
  .split(',')
  .map((r) => r.trim())
  .filter(Boolean);
const workerId = env('CORELLIA_WORKER_ID') ?? `${hostname()}-${process.pid}`;
const pollMs = Number(env('CORELLIA_WORKER_POLL_MS') ?? 2_000);

const { store, close: closeStore, pg: pgStore } = buildStore({ targetRepoRoot: repoRoot });
const pool = new pg.Pool({ connectionString: dbUrl });
const queue = new PgWorkerLink(pool);
let loop: WorkerLoop | undefined;
let closePatterns: () => Promise<void> = async () => {};

async function start(): Promise<void> {
  await pgStore?.ensureSchema();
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
  const workspace = { repoRoot };
  const jobs = selectJobEngine({ store, patterns, host, workspace, gitFor: (job) => provider.gitFor(job) });
  const credentialed = new CredentialedLink({
    link: queue,
    provider,
    recordKeySource: (jobId, worker, source) => queue.recordKeySource(jobId, worker, source),
    log: (line) => console.log(`[worker ${workerId}] ${line}`),
  });

  const mintImprovement = await openImprovementLoop({
    queue,
    store,
    factoryRepo: env('FACTORY_REPO_SLUG'),
    envelope: buildStandingEnvelope(),
    periodMs: buildStandingPeriodMs(),
    currentJob: () => loop?.current ?? null,
  });
  loop = new WorkerLoop({
    id: workerId,
    repos,
    host: hostname(),
    link: jobs.usesCredentials ? credentialed : queue,
    listener: new Listener({ engine: jobs.engine, store, repoRoot, ...(mintImprovement ? { mintImprovement } : {}) }),
    store,
    ...(pgStore ? { stamp: pgStore } : {}),
    bindJob: (claimed) => jobs.bind(claimed, workspace),
    pollMs,
  });
  await loop.start();
  console.log(`[worker ${workerId}] serving ${repos.join(', ')} from ${repoRoot}; polling every ${pollMs} ms`);
}

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[worker ${workerId}] ${signal} — leaving the queue`);
  const job = loop?.current;
  if (job) await preserveInFlight([job.id], repoRoot, store, `${signal}: worker shutting down`);
  try {
    await loop?.leave('worker shut down; worktree preserved');
  } catch (err) {
    console.error(`[worker ${workerId}] could not record the interruption:`, err);
  }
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
