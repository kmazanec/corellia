/**
 * The job queue in process memory: every side of the jobs contract over one
 * map. It is the reference semantics the Postgres implementations are tested
 * against, and the queue for tests and single-process development.
 *
 * Changes to the running set (claims, parks, finishes) run one at a time,
 * because charging a stopped job reads the event log: no claim may see the job
 * gone from the running set before its envelope shows what it spent.
 */

import type { CommissionInput } from '../contract/brief.js';
import type { ModelKeySource } from '../contract/credentials.js';
import {
  JOB_LEASE_MS,
  MAX_JOB_ATTEMPTS,
  type ClaimedJob,
  type EnqueueOptions,
  type EnvelopeTerms,
  type HoldReporter,
  type ImprovementMint,
  type ImprovementQueue,
  type JobBrief,
  type JobCommandResult,
  type JobHold,
  type JobOutcome,
  type JobQueue,
  type JobRecord,
  type JobResume,
  type WorkerLink,
  type WorkerRecord,
} from '../contract/jobs.js';
import {
  boundByBudgets,
  explainHolds,
  mintRefusal,
  nextJobFor,
  outOfMoney,
  resumeOf,
  serves,
  type ClaimFacts,
  type RepoRegistration,
} from './claim-rules.js';
import { nextTryAt, outOfTries } from './deferral.js';
import { MemorySpend, type CapHolder } from './memory-spend.js';
import { toMicros } from './micro-dollars.js';
import { charge, newEnvelope, openWindow, withTerms, type Envelope } from './standing-envelope.js';

export interface MemoryJobQueueOptions {
  now?: () => number;
  /** The measured dollars a job's tree has spent so far. Defaults to nothing, so envelopes and spend caps are never charged. */
  spentUsd?: (jobId: string) => Promise<number>;
}

export class MemoryJobQueue implements JobQueue, WorkerLink, ImprovementQueue, HoldReporter {
  readonly #jobs = new Map<string, JobRecord>();
  readonly #workers = new Map<string, WorkerRecord>();
  readonly #registry = new Map<string, RepoRegistration>();
  readonly #envelopes = new Map<string, Envelope>();
  readonly #spend = new MemorySpend();
  /** What each improvement job has been charged to its envelope so far. */
  readonly #chargedUsd = new Map<string, number>();
  /** What each job's runs have spent so far, up to the last time it stopped. */
  readonly #spentMicros = new Map<string, number>();
  /** The answer each running job was claimed with, kept until it parks or finishes. */
  readonly #resumes = new Map<string, JobResume>();
  /** How many times in a row an outage has put each job off, and when it may be tried again. */
  readonly #deferrals = new Map<string, { count: number; until: number }>();
  readonly #now: () => number;
  readonly #spentUsd: (jobId: string) => Promise<number>;
  /** Settles when the last change to the running set has. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(opts: MemoryJobQueueOptions = {}) {
    this.#now = opts.now ?? (() => Date.now());
    this.#spentUsd = opts.spentUsd ?? (async () => 0);
  }

  /** Put `repo` in the registry, or change its entry. */
  registerRepo(repo: string, registration: RepoRegistration): void {
    this.#registry.set(repo, registration);
  }

  /** `repo`'s standing envelope in its open window, or null. */
  envelope(repo: string): Envelope | null {
    const envelope = this.#envelopes.get(repo);
    return envelope ? openWindow(envelope, this.#now()) : null;
  }

  /** Cap what an org, one of its users, or its use of the operator's key may spend a month; null lifts the cap. */
  setSpendCap(orgId: string, holder: CapHolder, capUsd: number | null): void {
    this.#spend.setCap(orgId, holder, capUsd);
  }

  // ── JobQueue ──────────────────────────────────────────────────────────────

  async enqueue(input: CommissionInput, repo: string, opts: EnqueueOptions = {}): Promise<JobCommandResult> {
    if (this.#jobs.has(input.id)) return { ok: false, error: 'conflict', message: `job ${input.id} already exists` };
    const job = this.#add(input, repo, opts);
    return { ok: true, job: structuredClone(job) };
  }

  #add(input: CommissionInput, repo: string, opts: EnqueueOptions): JobRecord {
    const now = this.#now();
    const job: JobRecord = {
      id: input.id,
      repo,
      repoId: opts.repoId ?? this.#registeredId(repo, opts.orgId),
      title: input.title,
      input: structuredClone(input),
      state: 'queued',
      createdAt: now,
      updatedAt: now,
      workerId: null,
      affinityWorkerId: null,
      leaseUntil: null,
      attempts: 0,
      brief: null,
      answer: null,
      answeredBy: null,
      detail: null,
      kind: opts.kind ?? 'product',
      orgId: opts.orgId ?? null,
      commissionedBy: opts.commissionedBy ?? null,
      commissionedById: opts.commissionedById ?? null,
      keySource: null,
      keyId: null,
    };
    this.#jobs.set(job.id, job);
    return job;
  }

  /** The registry's id for `repo`, unless a job of `orgId` would not be on the repo registered there. */
  #registeredId(repo: string, orgId: string | undefined): string | null {
    const registered = this.#registry.get(repo);
    if (registered === undefined || registered.status === 'revoked') return null;
    return orgId === undefined || registered.orgId === orgId ? (registered.githubId ?? null) : null;
  }

  async answer(jobId: string, answer: string, by?: string): Promise<JobCommandResult> {
    const job = this.#jobs.get(jobId);
    if (!job) return { ok: false, error: 'not-found', message: `no job ${jobId}` };
    if (job.state !== 'parked') return { ok: false, error: 'conflict', message: `job ${jobId} is ${job.state}, not parked` };
    this.#update(job, { state: 'queued', answer, answeredBy: by ?? null });
    return { ok: true, job: structuredClone(job) };
  }

  async cancel(jobId: string): Promise<JobCommandResult> {
    const job = this.#jobs.get(jobId);
    if (!job) return { ok: false, error: 'not-found', message: `no job ${jobId}` };
    if (job.state !== 'queued') return { ok: false, error: 'conflict', message: `job ${jobId} is ${job.state}; only queued jobs cancel` };
    this.#update(job, { state: 'cancelled', detail: 'cancelled by the operator', affinityWorkerId: null });
    return { ok: true, job: structuredClone(job) };
  }

  async get(jobId: string): Promise<JobRecord | null> {
    const job = this.#jobs.get(jobId);
    return job ? structuredClone(job) : null;
  }

  async list(): Promise<JobRecord[]> {
    return [...this.#jobs.values()].sort((a, b) => a.createdAt - b.createdAt).map((j) => structuredClone(j));
  }

  async workers(): Promise<WorkerRecord[]> {
    return [...this.#workers.values()].map((w) => structuredClone(w));
  }

  // ── WorkerLink ────────────────────────────────────────────────────────────

  async register(worker: { id: string; repos: string[]; host: string }): Promise<void> {
    const now = this.#now();
    this.#workers.set(worker.id, { ...worker, repos: [...worker.repos], startedAt: now, lastSeenAt: now, currentJobId: null });
  }

  async deregister(workerId: string): Promise<void> {
    this.#workers.delete(workerId);
  }

  async heartbeat(workerId: string): Promise<boolean> {
    const now = this.#now();
    const worker = this.#workers.get(workerId);
    if (!worker) return false;
    worker.lastSeenAt = now;
    const job = worker.currentJobId ? this.#jobs.get(worker.currentJobId) : undefined;
    if (job?.state !== 'running' || job.workerId !== workerId) return false;
    this.#update(job, { leaseUntil: now + JOB_LEASE_MS });
    return true;
  }

  claim(workerId: string, repos: string[]): Promise<ClaimedJob | null> {
    return this.#inTurn(async () => {
      await this.#releaseLapsed(repos);
      const now = this.#now();
      const facts = this.#facts();
      for (const [jobId, detail] of outOfMoney(facts)) {
        this.#update(this.#jobs.get(jobId)!, { state: 'blocked', detail, brief: null, answer: null, answeredBy: null, affinityWorkerId: null });
      }
      const pick = nextJobFor({ id: workerId, repos }, facts);
      const job = pick && this.#jobs.get(pick.id);
      if (!job) return null;

      const resume = resumeOf(job);
      if (resume) this.#resumes.set(job.id, resume);
      const { input } = boundByBudgets(pick, facts);
      this.#update(job, {
        state: 'running',
        workerId,
        affinityWorkerId: null,
        leaseUntil: now + JOB_LEASE_MS,
        attempts: job.attempts + 1,
        brief: null,
        answer: null,
        answeredBy: null,
        detail: null,
        keySource: null,
        keyId: null,
      });
      this.#spend.grant({ ...job, input });
      const worker = this.#workers.get(workerId);
      if (worker) {
        worker.currentJobId = job.id;
        worker.lastSeenAt = now;
      }
      return { job: structuredClone({ ...job, input }), resume };
    });
  }

  park(jobId: string, workerId: string, brief: JobBrief): Promise<void> {
    return this.#stopHeld(jobId, workerId, () => {
      this.#resumes.delete(jobId);
      this.#deferrals.delete(jobId);
      return { state: 'parked', brief, affinityWorkerId: workerId };
    });
  }

  finish(jobId: string, workerId: string, outcome: JobOutcome, detail?: string): Promise<void> {
    return this.#stopHeld(jobId, workerId, () => {
      this.#resumes.delete(jobId);
      this.#deferrals.delete(jobId);
      return { state: outcome, affinityWorkerId: null, detail: detail ?? null };
    });
  }

  async defer(jobId: string, workerId: string, reason: string): Promise<'deferred' | 'blocked'> {
    const held = this.#jobs.get(jobId);
    if (held?.state !== 'running' || held.workerId !== workerId) return 'deferred'; // no longer this worker's to put off
    const count = this.#deferrals.get(jobId)?.count ?? 0;
    const until = nextTryAt(count, this.#now());
    if (until === null) {
      await this.finish(jobId, workerId, 'blocked', outOfTries(reason));
      return 'blocked';
    }
    await this.#stopHeld(jobId, workerId, (job) => {
      this.#deferrals.set(jobId, { count: count + 1, until });
      return { state: 'queued', ...this.#answerRestored(jobId), detail: reason, attempts: job.attempts - 1 };
    });
    return 'deferred';
  }

  letGo(jobId: string, workerId: string): Promise<void> {
    return this.#inTurn(async () => {
      const worker = this.#workers.get(workerId);
      if (worker?.currentJobId === jobId) worker.currentJobId = null;
      await this.#settleLate(jobId);
    });
  }

  /** Record whose model key the held job runs on, and the id of the org's. Nobody is billed for it here. */
  async recordKeySource(jobId: string, workerId: string, source: ModelKeySource, keyId: string | null): Promise<void> {
    const job = this.#jobs.get(jobId);
    if (job?.state === 'running' && job.workerId === workerId) Object.assign(job, { keySource: source, keyId });
  }

  async sweepExpiredParks(now: number): Promise<JobRecord[]> {
    const swept: JobRecord[] = [];
    for (const j of this.#jobs.values()) {
      if (j.state === 'parked' && j.brief && j.brief.deadline <= now) {
        this.#update(j, { state: 'blocked', affinityWorkerId: null, detail: 'brief unanswered past its deadline' });
        swept.push(structuredClone(j));
      }
    }
    return swept;
  }

  // ── ImprovementQueue ──────────────────────────────────────────────────────

  async mintImprovement(origin: JobRecord, commission: CommissionInput, factoryRepo: string): Promise<ImprovementMint> {
    const orgId = this.#registry.get(factoryRepo)?.orgId ?? null;
    const refusal = mintRefusal(origin, { orgId, hasEnvelope: this.#envelopes.has(factoryRepo) });
    if (refusal) return refusal;
    if (this.#jobs.has(commission.id)) return 'already-queued';
    this.#add(commission, factoryRepo, { kind: 'improvement', ...(orgId !== null ? { orgId } : {}) });
    return 'queued';
  }

  async setEnvelope(repo: string, terms: EnvelopeTerms): Promise<void> {
    const now = this.#now();
    const existing = this.#envelopes.get(repo);
    this.#envelopes.set(repo, existing ? withTerms(existing, terms, now) : newEnvelope(terms, now));
  }

  // ── HoldReporter ──────────────────────────────────────────────────────────

  async holds(): Promise<JobHold[]> {
    return explainHolds(this.#facts());
  }

  // ── internals ─────────────────────────────────────────────────────────────

  #facts(): ClaimFacts {
    const now = this.#now();
    const active = [...this.#jobs.values()].filter((j) => j.state === 'queued' || j.state === 'running');
    return {
      now,
      active,
      registry: this.#registry,
      envelopes: new Map([...this.#envelopes].map(([repo, e]) => [repo, openWindow(e, now)])),
      budgets: this.#spend.budgets(active.filter((j) => j.state === 'running'), now),
      workers: [...this.#workers.values()],
      deferredUntil: new Map([...this.#deferrals].map(([id, { until }]) => [id, until])),
      spentMicros: this.#spentMicros,
    };
  }

  /** Give a job that goes back to the queue the answer it was claimed with, and its preference for the worker it parked on. */
  #answerRestored(jobId: string): Partial<JobRecord> {
    const resume = this.#resumes.get(jobId);
    this.#resumes.delete(jobId);
    if (!resume) return {};
    const { question, answer, by, parkedOn } = resume;
    return { brief: { question, options: [], deadline: 0 }, answer, answeredBy: by ?? null, affinityWorkerId: parkedOn ?? null };
  }

  /** Put jobs whose worker went silent back in the queue, or fail them once they are out of claims. */
  async #releaseLapsed(repos: string[]): Promise<void> {
    const now = this.#now();
    for (const job of this.#jobs.values()) {
      if (job.state !== 'running' || job.leaseUntil === null || job.leaseUntil >= now) continue;
      if (job.attempts >= MAX_JOB_ATTEMPTS) {
        this.#resumes.delete(job.id);
        this.#update(job, { state: 'failed', leaseUntil: null, detail: `lease lost after ${job.attempts} claims` });
      } else if (serves(repos, job.repo, this.#registry) || this.#holdsUpWorkOn(repos, job)) {
        this.#update(job, { state: 'queued', leaseUntil: null, ...this.#answerRestored(job.id) });
      } else {
        continue;
      }
      await this.#settle(job);
    }
  }

  /** Whether an org with work waiting on `repos` may be waiting for what `job` holds of its spend caps. */
  #holdsUpWorkOn(repos: string[], job: JobRecord): boolean {
    if (job.orgId === null) return false;
    return [...this.#jobs.values()].some((j) => j.state === 'queued' && j.orgId === job.orgId && serves(repos, j.repo, this.#registry));
  }

  /** Apply `stop` to a job its worker still holds: charge what it spent and free the worker. */
  #stopHeld(jobId: string, workerId: string, stop: (job: JobRecord) => Partial<JobRecord>): Promise<void> {
    return this.#inTurn(async () => {
      const job = this.#jobs.get(jobId);
      if (!job || job.state !== 'running' || job.workerId !== workerId) return this.#settleLate(jobId);
      this.#update(job, { ...stop(job), leaseUntil: null });
      const worker = this.#workers.get(workerId);
      if (worker) worker.currentJobId = null;
      await this.#settle(job);
    });
  }

  /** Charge what a run logged after it lost the job. While another run has it, that one's end charges both. */
  async #settleLate(jobId: string): Promise<void> {
    const job = this.#jobs.get(jobId);
    if (job && job.state !== 'running') await this.#settle(job);
  }

  /** Charge a job that stopped running for what it has spent since it was last charged. */
  async #settle(job: JobRecord): Promise<void> {
    const total = await this.#spentUsd(job.id);
    this.#spentMicros.set(job.id, toMicros(total));
    this.#spend.settle(job, total, this.#now());
    if (job.kind !== 'improvement') return;
    const owed = total - (this.#chargedUsd.get(job.id) ?? 0);
    if (owed <= 0) return;
    const envelope = this.#envelopes.get(job.repo);
    if (envelope) this.#envelopes.set(job.repo, charge(envelope, owed, this.#now()));
    this.#chargedUsd.set(job.id, total);
  }

  #inTurn<T>(change: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(change);
    this.#turn = done.catch(() => {});
    return done;
  }

  #update(job: JobRecord, patch: Partial<JobRecord>): void {
    Object.assign(job, patch, { updatedAt: this.#now() });
  }
}
