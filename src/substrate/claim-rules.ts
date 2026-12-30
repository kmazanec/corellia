/**
 * When a queued job may be claimed, and by whom: one set of rules, applied by
 * every job queue under its claim lock (ADR-051, ADR-056). Pure functions over
 * {@link ClaimFacts}, so the queue that hands a job out and the console that
 * explains why it did not can never disagree.
 *
 * Whether the job's org has a usable model key is not a rule here. The
 * control plane checks it when a job is commissioned, and the worker's
 * credential provider when it takes one.
 */

import {
  ANY_REPO,
  JOB_LEASE_MS,
  type ImprovementMint,
  type JobHold,
  type JobHoldReason,
  type JobRecord,
  type JobResume,
  type WorkerRecord,
} from '../contract/jobs.js';
import { scopesOverlap } from '../listener/scope-overlap.js';
import { ceilingSpent, onWhatIsLeft } from './job-ceiling.js';
import { capProblem, cappedCeilingUsd, type OrgBudget } from './spend-caps.js';
import { allowanceUsd, type Envelope } from './standing-envelope.js';

/** A repo's row in the registry. Only a `ready` repo takes jobs. */
export interface RepoRegistration {
  orgId: string;
  status: string;
  /** Which repo it is, whatever its name. Absent when the registry does not say. */
  githubId?: string | null;
}

export interface ClaimFacts {
  now: number;
  /** Every queued and running job on the repos being considered. */
  active: readonly JobRecord[];
  registry: ReadonlyMap<string, RepoRegistration>;
  /** Standing envelopes by repo, each in the window open at `now`. */
  envelopes: ReadonlyMap<string, Envelope>;
  /** The budget of every org with a spend cap, by org id, in the month open at `now`. */
  budgets: ReadonlyMap<string, OrgBudget>;
  workers: readonly WorkerRecord[];
  /** When each job put off by an outage may be tried again, by job id. */
  deferredUntil: ReadonlyMap<string, number>;
  /** What each job's earlier runs spent, by job id, in micro-dollars. One without an entry spent nothing. */
  spentMicros: ReadonlyMap<string, number>;
}

type Claimer = Pick<WorkerRecord, 'id' | 'repos'>;

/** The job `worker` should take next, or null. */
export function nextJobFor(worker: Claimer, facts: ClaimFacts): JobRecord | null {
  const spent = outOfMoney(facts);
  return queued(facts).find((job) => !spent.has(job.id) && mayTake(worker, job, facts) && !holdOn(job, facts)) ?? null;
}

/** The queued jobs whose earlier runs left nothing of their ceiling, by id, each with what to tell a person. A claim ends them. */
export function outOfMoney({ active, spentMicros }: ClaimFacts): Map<string, string> {
  return new Map(
    active.flatMap((job) => {
      const problem = job.state === 'queued' ? ceilingSpent(job, spentMicros.get(job.id) ?? 0) : null;
      return problem === null ? [] : [[job.id, problem]];
    }),
  );
}

/** Every queued job no live worker may take, and why. */
export function explainHolds(facts: ClaimFacts): JobHold[] {
  return queued(facts).flatMap((job) => {
    const found = registryHold(job, facts) ?? coverageHold(job, facts) ?? holdOn(job, facts);
    return found ? [{ jobId: job.id, ...found }] : [];
  });
}

/** `job` as its claimer should run it: on no more dollars than its envelope and its org's spend caps can fund. */
export function boundByBudgets(job: JobRecord, facts: ClaimFacts): JobRecord {
  return boundByCaps(boundByEnvelope(job, facts), facts);
}

function boundByEnvelope(job: JobRecord, facts: ClaimFacts): JobRecord {
  if (job.kind !== 'improvement') return job;
  return { ...job, input: { ...job.input, spendCeilingUsd: improvementAllowance(job, facts) } };
}

/** What an answered job is resumed with, or null for a job that is not coming back from a park. */
export function resumeOf(job: JobRecord): JobResume | null {
  if (job.brief === null || job.answer === null) return null;
  const { answeredBy: by, affinityWorkerId: parkedOn } = job;
  return {
    question: job.brief.question,
    answer: job.answer,
    ...(by !== null ? { by } : {}),
    ...(parkedOn !== null ? { parkedOn } : {}),
  };
}

function boundByCaps(job: JobRecord, facts: ClaimFacts): JobRecord {
  const budget = budgetOf(job, facts);
  return budget ? { ...job, input: { ...job.input, spendCeilingUsd: cappedCeilingUsd(job, budget) } } : job;
}

/** The markup `job`'s org would pay if it is claimed now, as far as its caps need to know. */
export function markupOn(job: JobRecord, facts: ClaimFacts): number {
  return budgetOf(job, facts)?.payer.markupBps ?? 0;
}

/** Why `origin` may not mint improvement work for the factory's repo, or null when it may. */
export function mintRefusal(
  origin: JobRecord,
  factoryRepo: { orgId: string | null; hasEnvelope: boolean },
): Exclude<ImprovementMint, 'queued' | 'already-queued'> | null {
  if (origin.kind === 'improvement') return 'own-failure';
  if (origin.orgId !== null && origin.orgId !== factoryRepo.orgId) return 'other-org';
  return factoryRepo.hasEnvelope ? null : 'no-envelope';
}

// ── Who may take a job ──────────────────────────────────────────────────────

/** True when a worker registered with `repos` covers `repo`. {@link ANY_REPO} covers registered repos only. */
export function serves(repos: readonly string[], repo: string, registry: ClaimFacts['registry']): boolean {
  return repos.includes(repo) || (repos.includes(ANY_REPO) && registry.has(repo));
}

/** A parked job's worktree is on its holder's disk, so while the holder is alive only it may resume the job. */
function mayTake(worker: Claimer, job: JobRecord, facts: ClaimFacts): boolean {
  if (!serves(worker.repos, job.repo, facts.registry)) return false;
  const holder = job.affinityWorkerId;
  return holder === null || holder === worker.id || !facts.workers.some((w) => w.id === holder && isAlive(w, facts.now));
}

function coverageHold(job: JobRecord, facts: ClaimFacts): Hold | null {
  if (facts.workers.some((w) => isAlive(w, facts.now) && mayTake(w, job, facts))) return null;
  return hold('no-worker', `No live worker serves ${job.repo}.`);
}

function isAlive(worker: WorkerRecord, now: number): boolean {
  return worker.lastSeenAt >= now - JOB_LEASE_MS;
}

// ── When a job may be taken ─────────────────────────────────────────────────

type Hold = Omit<JobHold, 'jobId'>;

const hold = (reason: JobHoldReason, detail: string): Hold => ({ reason, detail });

function holdOn(job: JobRecord, facts: ClaimFacts): Hold | null {
  return (
    registryHold(job, facts) ??
    deferralHold(job, facts) ??
    productHold(job, facts) ??
    envelopeHold(job, facts) ??
    capHold(job, facts) ??
    scopeHold(job, facts)
  );
}

/**
 * A registered repo must be ready, and be the repo the job was queued for: names
 * pass from one repo to another. An unregistered one runs only jobs no org owns:
 * a fleet pinned to its own checkout.
 */
function registryHold(job: JobRecord, facts: ClaimFacts): Hold | null {
  const repo = facts.registry.get(job.repo);
  if (!repo) return job.orgId === null ? null : hold('repo-not-ready', `${job.repo} is not registered.`);
  if (repo.status !== 'ready') return hold('repo-not-ready', `${job.repo} is ${repo.status}, not ready.`);
  if (job.orgId !== null && job.orgId !== repo.orgId) {
    return hold('repo-not-ready', `${job.repo} is not registered to the org that owns this job.`);
  }
  // An operator's job from before the repo was registered names no repo but this one.
  const isAnyones = job.repoId === null && job.orgId === null;
  if (isAnyones || job.repoId === (repo.githubId ?? null)) return null;
  return hold('repo-not-ready', `${job.repo} is now the name of another repo than the one this job was queued for.`);
}

function deferralHold(job: JobRecord, facts: ClaimFacts): Hold | null {
  const until = facts.deferredUntil.get(job.id);
  if (until === undefined || until <= facts.now) return null;
  return hold('deferred', `${job.detail ?? 'A service this job needs was down'}. Trying again at ${new Date(until).toISOString()}.`);
}

/**
 * Improvement and maintenance wait while product work is queued or running on
 * the repo. A parked product job is waiting on a person, for as long as that
 * takes, so it holds nothing up.
 */
function productHold(job: JobRecord, facts: ClaimFacts): Hold | null {
  if (job.kind === 'product') return null;
  const product = facts.active.find((j) => j.repo === job.repo && j.kind === 'product');
  return product ? hold('waiting-on-product', `Product job ${product.id} is ${product.state} on ${job.repo}.`) : null;
}

function envelopeHold(job: JobRecord, facts: ClaimFacts): Hold | null {
  if (job.kind !== 'improvement' || improvementAllowance(job, facts) > 0) return null;
  const envelope = facts.envelopes.get(job.repo);
  if (!envelope) return hold('envelope-empty', `${job.repo} has no standing envelope.`);
  const { limitUsd, spentUsd } = envelope;
  return hold('envelope-empty', `The standing envelope cannot fund this job: $${spentUsd.toFixed(2)} of $${limitUsd.toFixed(2)} spent.`);
}

function improvementAllowance(job: JobRecord, facts: ClaimFacts): number {
  const envelope = facts.envelopes.get(job.repo);
  if (!envelope) return 0;
  const running = facts.active.filter(
    (j) => j.repo === job.repo && j.kind === 'improvement' && j.id !== job.id && isRunning(j, facts.now),
  );
  return allowanceUsd(job, envelope, running);
}

/** What an org's jobs may spend this month, however many run at once (ADR-063). */
function capHold(job: JobRecord, facts: ClaimFacts): Hold | null {
  const budget = budgetOf(job, facts);
  const problem = budget ? capProblem(job, budget) : null;
  return problem === null ? null : hold('spend-cap', problem);
}

function budgetOf(job: JobRecord, facts: ClaimFacts): OrgBudget | undefined {
  return job.orgId === null ? undefined : facts.budgets.get(job.orgId);
}

/** Two workers never edit the same paths at once. */
function scopeHold(job: JobRecord, facts: ClaimFacts): Hold | null {
  const rival = facts.active.find(
    (j) => j.repo === job.repo && isRunning(j, facts.now) && scopesOverlap(j.input.scope, job.input.scope),
  );
  return rival ? hold('scope-busy', `Running job ${rival.id} holds overlapping scope.`) : null;
}

function isRunning(job: JobRecord, now: number): boolean {
  return job.state === 'running' && job.leaseUntil !== null && job.leaseUntil >= now;
}

/**
 * Queued jobs in claim order, each asking only for what its earlier runs left of
 * its ceiling: product before anything else, then oldest first.
 */
function queued(facts: ClaimFacts): JobRecord[] {
  const rank = (j: JobRecord) => (j.kind === 'product' ? 0 : 1);
  return facts.active
    .filter((j) => j.state === 'queued')
    .map((j) => onWhatIsLeft(j, facts.spentMicros.get(j.id) ?? 0))
    .sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
}
