/**
 * The jobs contract (ADR-051): how commissions queue, how workers claim and
 * run them, and how parked jobs wait for an operator.
 *
 * A job is one commission run as one goal tree. Its id is the commission id,
 * which is also the tree's root goal id, so the job row and the event log join
 * on it. The job row holds lifecycle state only; everything that happened
 * inside the run lives in the event log (ADR-003).
 *
 * Two sides meet here:
 * - {@link JobQueue}: the control plane commissions, answers, and cancels jobs.
 * - {@link WorkerLink}: a worker registers, claims one job at a time, keeps its
 *   lease alive, and reports a park or a finish.
 *
 * Both can be implemented over any store. The factory ships an in-memory one
 * (tests, single process) and a Postgres one; the control plane implements
 * {@link JobQueue} over the same tables with its own client.
 */

import type { CommissionInput } from './brief.js';
import type { JobCredentials, ModelKeySource } from './credentials.js';

/**
 * Where a job is in its life.
 *
 * - `queued`      — waiting for a worker (new, or answered and waiting to resume).
 * - `running`     — a worker holds it under a lease.
 * - `parked`      — waiting on an operator answer to a decision brief.
 * - `done`        — finished clean.
 * - `failed`      — finished with blockers, or the run threw.
 * - `blocked`     — an operator has to act before this work can go on: a parked
 *                   brief went unanswered past its deadline (bounced), the job
 *                   had no usable credentials, its runs spent its ceiling, or
 *                   its repo's name passed to another repo.
 * - `interrupted` — the worker shut down mid-run and preserved its worktree.
 * - `cancelled`   — withdrawn by the operator before a worker took it.
 */
export type JobState = 'queued' | 'running' | 'parked' | 'done' | 'failed' | 'blocked' | 'interrupted' | 'cancelled';

export const TERMINAL_JOB_STATES: readonly JobState[] = ['done', 'failed', 'blocked', 'interrupted', 'cancelled'];

/** The question a parked job is waiting on. */
export interface JobBrief {
  question: string;
  options: string[];
  /** Wall-clock ms after which the park is swept to `blocked`. */
  deadline: number;
}

/**
 * What a job is for, which decides when it may be claimed.
 *
 * - `product`     — commissioned work. Always claimable when its scope is free.
 * - `improvement` — the factory working on itself (ADR-027): claimable only while
 *                   no product work is queued or running for the repo and the
 *                   standing envelope has dollars left.
 * - `maintenance` — upkeep the factory schedules (knowledge refresh, memory
 *                   consolidation). Yields to product work like improvement does.
 */
export type JobKind = 'product' | 'improvement' | 'maintenance';

/** Who asked for a job and on whose behalf it runs. All optional; a single-operator queue sets none. */
export interface EnqueueOptions {
  /** Defaults to `product`. */
  kind?: JobKind;
  /** The org that owns the job, when the control plane has orgs. */
  orgId?: string;
  /** GitHub's id for the repo. Left out, it is the registry's for a repo of that name that the job's org owns. */
  repoId?: string;
  /** The GitHub login that commissioned it. */
  commissionedBy?: string;
  /** GitHub's id for that user, which a new login does not change. */
  commissionedById?: string;
}

export interface JobRecord {
  /** The commission id: also the root goal id in the event log. */
  id: string;
  /** Which repository the job targets; only workers serving it may claim it. */
  repo: string;
  /**
   * GitHub's id for that repository, which decides what the job may run on and who
   * may see it: {@link repo} is a name, and a name can pass to another repo. Null
   * for a job on a repo outside the registry.
   */
  repoId: string | null;
  title: string;
  input: CommissionInput;
  state: JobState;
  createdAt: number;
  updatedAt: number;
  /** The worker holding (or that last held) the job. */
  workerId: string | null;
  /**
   * The worker a parked job should resume on, because its worktree is on that
   * worker's disk (ADR-051 § Parked jobs). It binds only while that worker is
   * registered and seen within {@link JOB_LEASE_MS}; once it has left or gone
   * silent, any worker serving the repo may take the job. Null for jobs any
   * worker may take.
   */
  affinityWorkerId: string | null;
  /** Lease expiry while running; a lapsed lease makes the job claimable again. */
  leaseUntil: number | null;
  /** How many times a worker has claimed it. */
  attempts: number;
  brief: JobBrief | null;
  /** The operator's answer to {@link brief}, waiting to be resumed with. */
  answer: string | null;
  /** Who gave {@link answer}, when that is known. */
  answeredBy: string | null;
  /** A one-line reason for a terminal state other than `done`, or for what a queued job was put off by. */
  detail: string | null;
  kind: JobKind;
  orgId: string | null;
  /** The login the commissioner had then, for people to read. */
  commissionedBy: string | null;
  /** GitHub's id for the commissioner, which spend caps go by. Null when no GitHub user asked. */
  commissionedById: string | null;
  /** Whose model key the last claim ran on; null before a claim, or when the worker used its own environment. */
  keySource: ModelKeySource | null;
  /**
   * The id of the org's stored key the last claim ran on; null whenever
   * {@link keySource} is not `org`. It names a key without giving it away, and
   * outlives it: the key may since have been replaced or removed.
   */
  keyId: string | null;
}

/** In a worker's `repos`: serve every repo in the registry, and nothing outside it. */
export const ANY_REPO = '*';

export interface WorkerRecord {
  id: string;
  /** Repositories this worker can run jobs for, or {@link ANY_REPO}. */
  repos: string[];
  host: string;
  startedAt: number;
  lastSeenAt: number;
  currentJobId: string | null;
}

/** The answered question a job is resumed with. */
export interface JobResume {
  question: string;
  answer: string;
  /** Who answered, when that is known. */
  by?: string;
  /** The worker the job parked on, whose disk its worktree is on. Absent when the queue does not know. */
  parkedOn?: string;
}

/**
 * A job handed to a worker. `resume` is set when it is picking up an answered
 * park, and stays with the job until it parks again or finishes: a worker lost
 * mid-run does not take the operator's answer with it.
 */
export interface ClaimedJob {
  job: JobRecord;
  resume: JobResume | null;
  /** Credentials resolved for this job; absent when the worker runs on its own environment. */
  credentials?: JobCredentials;
}

export type JobOutcome = 'done' | 'failed' | 'blocked' | 'interrupted';

/** The worker's side of the queue. One job at a time per worker. */
export interface WorkerLink {
  register(worker: { id: string; repos: string[]; host: string }): Promise<void>;
  deregister(workerId: string): Promise<void>;
  /**
   * Mark the worker alive and extend the lease on the job it holds, if any.
   * Answers whether it holds one: false once the job it claimed has been taken
   * back, given to another worker, or ended, and then its run must stop.
   */
  heartbeat(workerId: string): Promise<boolean>;
  /**
   * Take the next claimable job for one of `repos`, or null: product work first,
   * then the oldest. A job whose lease lapsed counts as queued again. What makes
   * a queued job claimable is one set of rules for every implementation
   * (`src/substrate/claim-rules.ts`, ADR-056); {@link JobHold} names each reason
   * a job can fail them. A job comes back with its spend ceiling lowered to what
   * its earlier runs left of it, and to what its org's spend caps, and an
   * improvement job's envelope, can still fund. A waiting job whose earlier runs
   * left nothing of its ceiling ends `blocked` here.
   */
  claim(workerId: string, repos: string[]): Promise<ClaimedJob | null>;
  /** Record that the held job parked on `brief`. The worker is free again. */
  park(jobId: string, workerId: string, brief: JobBrief): Promise<void>;
  /** Record that the held job finished. The worker is free again. */
  finish(jobId: string, workerId: string, outcome: JobOutcome, detail?: string): Promise<void>;
  /**
   * Put the held job back in the queue because something outside it was down, to
   * be claimed again after a pause (`src/substrate/deferral.ts`). The claim does
   * not count against the job, and an answer it was claimed with stays with it.
   * A job put off too many times in a row ends `blocked` instead. The worker is
   * free again either way.
   */
  defer(jobId: string, workerId: string, reason: string): Promise<'deferred' | 'blocked'>;
  /**
   * Record that the worker's run of a job it lost has ended. The worker is free,
   * and the job is left as it is. What the run spent after losing the job is
   * counted now, unless another run has the job, whose own end counts it.
   */
  letGo(jobId: string, workerId: string): Promise<void>;
  /** Move parked jobs past their deadline to `blocked`; returns the jobs moved. */
  sweepExpiredParks(now: number): Promise<JobRecord[]>;
}

/**
 * Why a queued job cannot be claimed by anyone right now (ADR-056).
 *
 * - `repo-not-ready`     — the repo is registered but not `ready`, belongs to
 *                          another org than the job, or is another repo than the
 *                          one the job was queued for, now under its name.
 * - `no-worker`          — no live worker serves the repo.
 * - `waiting-on-product` — product work is queued or running on the repo.
 * - `envelope-empty`     — the repo's standing envelope cannot fund the job, or
 *                          the repo has none.
 * - `spend-cap`          — a spend cap on the job's org, or on whoever
 *                          commissioned it, leaves too little for it (ADR-063).
 * - `scope-busy`         — a running job on the repo holds overlapping scope.
 * - `deferred`           — a service the job needs was down when it was last
 *                          claimed, and the pause before its next try is not over.
 */
export type JobHoldReason =
  | 'repo-not-ready'
  | 'no-worker'
  | 'waiting-on-product'
  | 'envelope-empty'
  | 'spend-cap'
  | 'scope-busy'
  | 'deferred';

export interface JobHold {
  jobId: string;
  reason: JobHoldReason;
  /** One plain sentence for an operator. */
  detail: string;
}

/** Explains the queue. Read-only. */
export interface HoldReporter {
  /** Every queued job no worker may take now, and why. A queued job without an entry is waiting only for a free worker. */
  holds(): Promise<JobHold[]>;
}

/** What a repo's improvement jobs may spend, set by the operator. */
export interface EnvelopeTerms {
  /** Dollars per window. */
  limitUsd: number;
  /** Window length; null for one window that never resets. */
  periodMs: number | null;
}

/**
 * What became of a request to queue improvement work.
 *
 * - `queued`         — the job was added.
 * - `already-queued` — the originating job already has its improvement job.
 * - `own-failure`    — the originating job is itself improvement work.
 * - `other-org`      — the originating job belongs to an org that does not own
 *                      the factory's repo, so its run stays private to that org.
 * - `no-envelope`    — the factory's repo has no standing envelope: the loop is off.
 */
export type ImprovementMint = 'queued' | 'already-queued' | 'own-failure' | 'other-org' | 'no-envelope';

/** The improvement loop's side of the queue (ADR-027, ADR-056). */
export interface ImprovementQueue {
  /**
   * Queue `commission` as the improvement job for `origin`, on `factoryRepo`.
   * The commission's id is the job's identity: repeating the call adds nothing.
   */
  mintImprovement(origin: JobRecord, commission: CommissionInput, factoryRepo: string): Promise<ImprovementMint>;
  /** Create `repo`'s standing envelope or change its terms. Dollars already spent in the open window stay spent. */
  setEnvelope(repo: string, terms: EnvelopeTerms): Promise<void>;
}

export type JobCommandError = 'not-found' | 'conflict';

export type JobCommandResult = { ok: true; job: JobRecord } | { ok: false; error: JobCommandError; message: string };

/** The control plane's side of the queue. */
export interface JobQueue {
  /** Queue a new job. Fails with `conflict` when the id is already taken. */
  enqueue(input: CommissionInput, repo: string, opts?: EnqueueOptions): Promise<JobCommandResult>;
  /** Answer a parked job, as `by` when known; it re-queues for its affinity worker. */
  answer(jobId: string, answer: string, by?: string): Promise<JobCommandResult>;
  /** Withdraw a job no worker has taken yet. */
  cancel(jobId: string): Promise<JobCommandResult>;
  get(jobId: string): Promise<JobRecord | null>;
  list(): Promise<JobRecord[]>;
  workers(): Promise<WorkerRecord[]>;
}

/** Lease length and claim cap shared by every implementation. */
export const JOB_LEASE_MS = 60_000;
export const MAX_JOB_ATTEMPTS = 3;
