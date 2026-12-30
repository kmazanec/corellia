/**
 * The queue worker's engine (ADR-053): one engine for the worker's life, bound
 * to each claimed job in turn.
 *
 * The stores, the pattern store, and the engine itself belong to the worker.
 * What differs between jobs is bound just before a run and dropped just after:
 * the brain, built on the job's model keys, and the sandbox, which names the
 * job's checkout and carries its GitHub token.
 */

import { keyedFetch, type KeyFault } from '../brains/keyed-fetch.js';
import { houseModelKeys, jobModelEnv, MODEL_PROVIDERS, REQUIRED_KEY } from '../brains/model-env.js';
import type { Brain } from '../contract/brain.js';
import type { CredentialProvider, ModelCredential } from '../contract/credentials.js';
import type { EventStore } from '../contract/events.js';
import type { ClaimedJob, JobRecord } from '../contract/jobs.js';
import type { PatternStore } from '../contract/pattern.js';
import { jobGitToken } from '../credentials/job-git-token.js';
import { CredentialRefusal } from '../credentials/refusal.js';
import type { SandboxConfig } from '../engine/assembly.js';
import type { Engine } from '../engine/engine.js';
import { operatorGitToken, type GitTokenSource } from '../engine/git-token.js';
import type { FetchTransport } from '../engine/pr-tools.js';
import { scrubEnv } from '../engine/scrub-env.js';
import { sharedStoreBeside } from './config.js';
import { liveSandbox, logSandbox, selectSimulatedEngine } from './engine-selection.js';
import { buildLiveBrain, buildLiveEngine, withLiveTools } from './live-engine.js';
import { semanticSearchFromEnv } from './semantic-search.js';

/** Where a job's repo is on this worker's disk. */
export interface JobWorkspace {
  repoRoot: string;
}

export interface JobEngine {
  engine: Engine;
  /** False for an engine that calls no provider, whose jobs need no credentials. */
  usesCredentials: boolean;
  /**
   * Make the engine ready to run one claimed job in `workspace`. Returns the
   * release, which drops the job's keys. Throws a {@link CredentialRefusal} when
   * there is no model key to run on.
   */
  bind(claimed: ClaimedJob, workspace: JobWorkspace): () => void;
}

export interface JobEngineOptions {
  store: EventStore;
  /** The shared type/global memory store; defaults to the one the host's environment names. */
  sharedStore?: EventStore;
  patterns: PatternStore;
  /** The worker's environment with its secrets, for jobs that bring no credentials of their own. */
  host: Readonly<NodeJS.ProcessEnv>;
  /** Renews a job's GitHub token when it outlives the one it was claimed with. */
  gitFor: CredentialProvider['gitFor'];
  /** The checkout the engine is described with at start; every job names its own. */
  workspace: JobWorkspace;
  /** Model calls; defaults to the global fetch. */
  modelFetch?: typeof fetch;
  /** GitHub REST calls from `open_pr`; defaults to the global fetch. */
  githubFetch?: FetchTransport;
}

export function selectJobEngine(opts: JobEngineOptions): JobEngine {
  const simulated = selectSimulatedEngine(opts.store);
  return simulated ? { engine: simulated, usesCredentials: false, bind: () => () => {} } : buildJobEngine(opts);
}

export function buildJobEngine(opts: JobEngineOptions): JobEngine {
  const sandbox = liveSandbox(opts.workspace.repoRoot);
  const engine = buildLiveEngine({
    store: opts.store,
    sharedStore: opts.sharedStore ?? sharedStoreBeside(opts.store, opts.host),
    patterns: opts.patterns,
    sandbox,
    brain: UNBOUND_BRAIN,
  });
  console.log('[engine]: live engine — each job runs on its own model keys and GitHub token');
  logSandbox(sandbox);

  return {
    engine,
    usesCredentials: true,
    bind(claimed, workspace) {
      const model = claimed.credentials?.model ?? hostModelCredential(opts.host);
      const { brain, refusal } = jobBrain(claimed.job, model, opts);
      const sandbox = withLiveTools({
        ...jobSandbox(claimed, workspace, opts),
        ...jobSemanticSearch(claimed.job, model, workspace, opts.host),
      });
      engine.bindJob({ brain, refusal, sandbox, confineMemory: !isFactoryRepo(claimed.job.repo, opts.host) });
      return () => engine.bindJob(null);
    },
  };
}

/** Only the factory's own improvement jobs may teach every repo. */
function isFactoryRepo(repo: string, host: Readonly<NodeJS.ProcessEnv>): boolean {
  return host['FACTORY_REPO_SLUG']?.toLowerCase() === repo.toLowerCase();
}

/** The job's brain, and whether the org's key it runs on has been refused since. */
function jobBrain(
  job: JobRecord,
  model: ModelCredential,
  opts: JobEngineOptions,
): { brain: Brain; refusal: () => Error | null } {
  let refused: CredentialRefusal | null = null;
  const fetchImpl = keyedFetch({
    keys: model.env,
    ...(opts.modelFetch !== undefined ? { fetchImpl: opts.modelFetch } : {}),
    // The operator's own key failing is the factory's provider failure (ADR-018),
    // handled where every other one is. An org's key failing is the org's to fix.
    ...(model.source === 'org'
      ? { onKeyRefused: (name: string, fault: KeyFault) => { refused ??= new CredentialRefusal(orgKeyReason(job, name, fault)); } }
      : {}),
  });
  return { brain: buildLiveBrain(jobModelEnv(opts.host, model.env), fetchImpl), refusal: () => refused };
}

/**
 * Search by meaning over the job's checkout, paid for by whoever pays for the
 * job's model calls. An org's job sees the operator's embedding settings but none
 * of the operator's keys, so it searches only where its own key can.
 */
function jobSemanticSearch(
  job: JobRecord,
  model: ModelCredential,
  { repoRoot }: JobWorkspace,
  host: Readonly<NodeJS.ProcessEnv>,
): Pick<SandboxConfig, 'semanticIndex'> {
  const env = model.source === 'house' ? host : { ...scrubEnv(host), ...model.env };
  return semanticSearchFromEnv(repoRoot, job.repo, env, host['DATABASE_URL']);
}

/** A job that brings no model credential runs on the worker's own keys. */
function hostModelCredential(host: Readonly<NodeJS.ProcessEnv>): ModelCredential {
  const env = houseModelKeys(host);
  if (env[REQUIRED_KEY] === undefined) {
    throw new CredentialRefusal(`this worker has no model key to run the job on: set ${REQUIRED_KEY} on its host`);
  }
  return { source: 'house', keyId: null, env };
}

/** The sandbox for the job's checkout, pushing with the job's own token when it has one. */
function jobSandbox({ job, credentials }: ClaimedJob, { repoRoot }: JobWorkspace, opts: JobEngineOptions): SandboxConfig {
  const git = credentials?.git ?? null;
  const sandbox = git === null ? liveSandbox(repoRoot) : liveSandbox(repoRoot, job.repo);
  if (sandbox.prBoundary === undefined) return sandbox;

  const gitToken: GitTokenSource =
    git === null ? operatorGitToken(opts.host) : jobGitToken({ repo: job.repo, claimed: git, refresh: () => opts.gitFor(job) });
  return {
    ...sandbox,
    prBoundary: {
      ...sandbox.prBoundary,
      gitToken,
      ...(opts.githubFetch !== undefined ? { fetchTransport: opts.githubFetch } : {}),
    },
  };
}

function orgKeyReason(job: JobRecord, keyName: string, fault: KeyFault): string {
  const org = job.repo.split('/')[0];
  const label = Object.values(MODEL_PROVIDERS).find((provider) => provider.env === keyName)?.label ?? 'model';
  const what = {
    invalid: `${label} rejected ${org}'s API key as invalid or revoked: replace it in the org's settings`,
    'out-of-credit': `${org}'s ${label} API key is out of credit: top it up with ${label}, or replace it in the org's settings`,
    forbidden: `${label} refused ${org}'s API key for a model this job needs: allow the key more, or replace it in the org's settings`,
  }[fault];
  return `${what}. Then commission the job again.`;
}

/** Stands in for the engine's own brain, which a worker's engine never uses. */
const UNBOUND_BRAIN: Brain = {
  decide: unbound,
  produce: unbound,
  judge: unbound,
  repair: unbound,
  step: unbound,
};

function unbound(): Promise<never> {
  return Promise.reject(new Error('no job is bound to this engine'));
}
