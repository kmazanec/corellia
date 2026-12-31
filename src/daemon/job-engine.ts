/**
 * The queue worker's engine (ADR-053): one engine for the worker's life, bound
 * to each claimed job in turn.
 *
 * The stores, the pattern store, and the engine itself belong to the worker.
 * What differs between jobs is bound just before a run and dropped just after:
 * the brain, built on the job's model keys; the sandbox, which names the job's
 * checkout and carries its GitHub token; and what is known about the job's repo.
 * The first two ask the worker's hold on the job before they act, so a run that has
 * lost its job stops (ADR-051).
 */

import { houseModelKeys, jobModelEnv, REQUIRED_KEY } from '../brains/model-env.js';
import type { Brain } from '../contract/brain.js';
import type { CredentialProvider, ModelCredential } from '../contract/credentials.js';
import type { EventStore } from '../contract/events.js';
import type { ClaimedJob, JobRecord } from '../contract/jobs.js';
import type { PatternStore } from '../contract/pattern.js';
import { jobGitToken } from '../credentials/job-git-token.js';
import { CredentialRefusal } from '../credentials/refusal.js';
import { watchKeys } from '../credentials/watched-keys.js';
import { assembleKnowledgeWiring, type SandboxConfig } from '../engine/assembly.js';
import type { Engine } from '../engine/engine.js';
import type { JobBinding } from '../engine/options.js';
import { operatorGitToken, type GitTokenSource } from '../engine/git-token.js';
import type { FetchTransport } from '../engine/pr-tools.js';
import type { PullRequestRevision } from '../engine/revision/pull-request-revision.js';
import { scrubEnv } from '../engine/scrub-env.js';
import { originatingRepo } from '../listener/improvement-commission.js';
import { learnsRepoFirst, sharedStoreBeside } from './config.js';
import { liveSandbox, logKnowledge, logSandbox, selectSimulatedEngine } from './engine-selection.js';
import { heldFetch, heldGitToken, type JobHold } from './job-hold.js';
import { buildLiveBrain, buildLiveEngine, buildLiveRegistry, withLiveTools } from './live-engine.js';
import { semanticSearchFromEnv } from './semantic-search.js';

/** Where a job's repo is on this worker's disk. */
export interface JobWorkspace {
  repoRoot: string;
  /**
   * The repo's registered default branch, for a clone the worker manages. PRs go
   * to it and pushes never do, and pushes go to the job's repo on GitHub whatever
   * the clone's remote says. Absent for a checkout the operator made.
   */
  defaultBranch?: string;
  /** The pull request the job revises, already fetched. Absent for a job that revises none. */
  revision?: PullRequestRevision;
}

export interface JobEngine {
  engine: Engine;
  /** False for an engine that calls no provider, whose jobs need no credentials. */
  usesCredentials: boolean;
  /**
   * Make the engine ready to run one claimed job in `workspace`. Returns the
   * release, which drops the job's keys. Throws a {@link CredentialRefusal} when
   * there is no model key to run on. `hold` stops the run when the job is lost.
   */
  bind(claimed: ClaimedJob, workspace: JobWorkspace, hold: JobHold): () => void;
  /** The token to clone the job's repo with, or null when neither the job nor the operator has one. */
  cloneToken(claimed: ClaimedJob): Promise<string | null>;
}

export interface JobEngineOptions {
  /** The worker's log. While a job runs, whoever hosts this engine narrows what it reads to what the job may see. */
  store: EventStore;
  /** The shared type/global memory store; defaults to the one the host's environment names. */
  sharedStore?: EventStore;
  patterns: PatternStore;
  /** The worker's environment with its secrets, for jobs that bring no credentials of their own. */
  host: Readonly<NodeJS.ProcessEnv>;
  /** Renews a job's GitHub token when it outlives the one it was claimed with. */
  gitFor: CredentialProvider['gitFor'];
  /** The checkout the engine is described with at start, or null for a worker with none until it has a job. Every job names its own. */
  workspace: JobWorkspace | null;
  /** Model calls; defaults to the global fetch. */
  modelFetch?: typeof fetch;
  /** GitHub REST calls from `open_pr` and `answer_review`; defaults to the global fetch. */
  githubFetch?: FetchTransport;
}

export function selectJobEngine(opts: JobEngineOptions): JobEngine {
  const simulated = selectSimulatedEngine(opts.store);
  if (simulated === null) return buildJobEngine(opts);
  return { engine: simulated, usesCredentials: false, bind: () => () => {}, cloneToken: async () => null };
}

export function buildJobEngine(opts: JobEngineOptions): JobEngine {
  const sandbox = opts.workspace === null ? liveSandbox(process.cwd(), null) : liveSandbox(opts.workspace.repoRoot);
  const engine = buildLiveEngine({
    store: opts.store,
    sharedStore: opts.sharedStore ?? sharedStoreBeside(opts.store, opts.host),
    patterns: opts.patterns,
    sandbox,
    brain: UNBOUND_BRAIN,
  });
  const { registry } = buildLiveRegistry();
  const learnsFirst = learnsRepoFirst(opts.host);
  console.log('[engine]: live engine — each job runs on its own model keys and GitHub token');
  logKnowledge(learnsFirst);
  if (opts.workspace !== null) logSandbox(sandbox);

  return {
    engine,
    usesCredentials: true,
    bind(claimed, workspace, hold) {
      const model = claimed.credentials?.model ?? hostModelCredential(opts.host);
      const { brain, refusal } = jobBrain(claimed.job, model, hold, opts);
      const sandbox = withLiveTools({
        ...jobSandbox(claimed, workspace, hold, opts),
        ...jobSemanticSearch(claimed.job, model, workspace, opts.host),
      });
      engine.bindJob({
        brain,
        refusal,
        sandbox,
        ...(learnsFirst ? { knowledge: assembleKnowledgeWiring(sandbox, opts.store, registry) } : {}),
        ...memoryConfinement(claimed.job, opts.host),
      });
      return () => engine.bindJob(null);
    },
    async cloneToken(claimed) {
      const answer = await tokenSource(claimed, opts).token();
      return answer.ok ? answer.token : null;
    },
  };
}

/**
 * Only work that has read nothing but the factory's own repo may teach every
 * repo. An improvement job answering another repo's run has read that run's log.
 */
function memoryConfinement(job: JobRecord, host: Readonly<NodeJS.ProcessEnv>): Pick<JobBinding, 'confineMemory'> {
  const isFactorys = (repo: string): boolean => host['FACTORY_REPO_SLUG']?.toLowerCase() === repo.toLowerCase();
  if (!isFactorys(job.repo)) return { confineMemory: {} };
  if (job.kind !== 'improvement') return {};
  const origin = originatingRepo(job.input);
  if (origin === null) return { confineMemory: {} };
  return isFactorys(origin) ? {} : { confineMemory: { alsoAbout: origin.toLowerCase() } };
}

/** The job's brain, and what has stopped it since: the key it runs on was refused, or the job was lost. */
function jobBrain(
  job: JobRecord,
  model: ModelCredential,
  hold: JobHold,
  opts: JobEngineOptions,
): { brain: Brain; refusal: () => Error | null } {
  const keys = watchKeys(model.env, model.source === 'org' ? { org: job.repo.split('/')[0]! } : 'factory', opts.modelFetch);
  return { brain: buildLiveBrain(jobModelEnv(opts.host, model.env), heldFetch(hold, keys.fetch)), refusal: () => hold.lost ?? keys.refusal() };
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

/** Whether the job's branches are at its own repo on GitHub, whatever the checkout's remote says. */
export function pushesToJobsRepo({ credentials }: ClaimedJob, { defaultBranch }: JobWorkspace): boolean {
  return credentials?.git != null || defaultBranch !== undefined;
}

/** The sandbox for the job's checkout, pushing with the job's own token when it has one. */
function jobSandbox(claimed: ClaimedJob, workspace: JobWorkspace, hold: JobHold, opts: JobEngineOptions): SandboxConfig {
  const { repoRoot, defaultBranch, revision } = workspace;
  const isJobsOwnRepo = pushesToJobsRepo(claimed, workspace);
  const sandbox: SandboxConfig = {
    ...(isJobsOwnRepo ? liveSandbox(repoRoot, claimed.job.repo) : liveSandbox(repoRoot)),
    queueAttempt: claimed.job.attempts,
    hold,
    ...(revision !== undefined ? { revision } : {}),
  };
  if (sandbox.prBoundary === undefined) return sandbox;

  const source: GitTokenSource = isJobsOwnRepo
    ? { ...tokenSource(claimed, opts), repo: claimed.job.repo }
    : tokenSource(claimed, opts);
  return {
    ...sandbox,
    prBoundary: {
      ...sandbox.prBoundary,
      gitToken: heldGitToken(hold, source),
      ...(defaultBranch !== undefined ? { defaultBranch } : {}),
      ...(opts.githubFetch !== undefined ? { fetchTransport: opts.githubFetch } : {}),
    },
  };
}

/** The job's own GitHub token, or the operator's for a job that brings none. */
function tokenSource({ job, credentials }: ClaimedJob, opts: JobEngineOptions): GitTokenSource {
  const git = credentials?.git ?? null;
  return git === null ? operatorGitToken(opts.host) : jobGitToken({ repo: job.repo, claimed: git, refresh: () => opts.gitFor(job) });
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
