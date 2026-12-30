/**
 * The queue worker's loop (ADR-051): register, then repeatedly sweep expired
 * parks, claim one job, and run it to a park or a finish, keeping its lease
 * alive meanwhile. One job at a time; parallelism is more workers.
 *
 * The worker runs each job through its own {@link Listener}, so the listener
 * stays the single brief authority for the run (ADR-008). A park the listener
 * records is handed straight to the queue, which owns waiting and answers
 * from then on; a claimed answer comes back through {@link Listener.resume}.
 *
 * A job refused by its credentials or its repo is recorded `blocked`, not
 * `failed`: an operator has to change something before it can run (ADR-053). One
 * that could not be made ready because something was down goes back to the queue
 * for a later try (ADR-064). One the queue gave to another worker is stopped, and
 * its row left alone: it is that worker's now.
 */

import type { EventStore } from '../contract/events.js';
import type { ClaimedJob, JobOutcome, JobRecord, JobResume, WorkerLink } from '../contract/jobs.js';
import { isOutage } from '../credentials/outage.js';
import { credentialFault, CredentialRefusal } from '../credentials/refusal.js';
import type { Listener } from '../listener/listener.js';
import { closeUnanswered } from '../listener/questions.js';
import type { EventContext } from '../substrate/pg-event-store.js';
import { WorkspaceOutage, WorkspaceRefusal } from '../workspace/failures.js';
import { JobHold } from './job-hold.js';
import { lostParkedWork } from './parked-work.js';

/** What one claimed job runs in: made before the run, released after it. */
export interface JobRun {
  /** Runs the job, on an engine made ready for it, credentials included. */
  listener: Listener;
  /** The checkout the job's worktree is made from. */
  repoRoot: string;
  release(): Promise<void>;
}

/** Makes one claimed job ready to run, for as long as the worker holds it. */
export type OpenJob = (claimed: ClaimedJob, hold: JobHold) => Promise<JobRun>;

/** `openJob` prepares each job; a `listener` alone runs them all as it is, in the current directory. */
export type WorkerLoopOptions = LoopSettings & ({ openJob: OpenJob } | { listener: Listener });

interface LoopSettings {
  id: string;
  /** The repo keys to take jobs for: fixed, or asked for before every claim. */
  repos: string[] | (() => Promise<string[]>);
  host: string;
  link: WorkerLink;
  /** The store the listener appends to, for the worker's own events. */
  store: EventStore;
  /** Stamps appended events with the job being run (a `PgEventStore`), when the store supports it. */
  stamp?: { setContext(context: EventContext | null): void };
  /** Upkeep of the worker's own, done before each claim, while it holds no job. */
  betweenJobs?: () => Promise<void>;
  pollMs?: number;
  heartbeatMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

export type TickResult = 'idle' | 'ran';

/** How a job went, and what tells the queue. Telling it twice does no harm. */
interface Outcome {
  jobId: string;
  record: () => Promise<void>;
}

export class WorkerLoop {
  readonly #o: Required<Omit<LoopSettings, 'stamp'>> & Pick<LoopSettings, 'stamp'>;
  readonly #openJob: OpenJob;
  #running = false;
  #left = false;
  #serving: string[] = [];
  #current: ClaimedJob | null = null;
  #repoRoot: string | null = null;
  /**
   * How the last job went, until the queue has it. The queue may be the very
   * thing that is down, and a job left `running` would be kept so by this
   * worker's heartbeats.
   */
  #unrecorded: Outcome | null = null;
  #stopped: Promise<void> | null = null;

  constructor(opts: WorkerLoopOptions) {
    this.#o = {
      betweenJobs: async () => {},
      pollMs: 2_000,
      heartbeatMs: 15_000,
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      log: (line) => console.log(`[worker ${opts.id}] ${line}`),
      ...opts,
    };
    this.#openJob =
      'openJob' in opts ? opts.openJob : async () => ({ listener: opts.listener, repoRoot: process.cwd(), release: async () => {} });
  }

  /** The job being run right now, if any. */
  get current(): JobRecord | null {
    return this.#current?.job ?? null;
  }

  /** The checkout that job is being worked on in; null while there is no job, or before its checkout is ready. */
  get repoRoot(): string | null {
    return this.#repoRoot;
  }

  async start(): Promise<void> {
    await this.#register(await this.#repos());
    this.#running = true;
    this.#stopped = this.#loop();
  }

  /** Stop claiming. Resolves once the loop has let go (a running job keeps running). */
  async stop(): Promise<void> {
    this.#running = false;
    await this.#stopped;
  }

  /**
   * Leave the queue: record the job in hand as interrupted (its worktree is
   * the caller's to preserve) and deregister. A job that has not started has
   * nothing to preserve, so it goes back to the queue instead.
   */
  async leave(reason: string): Promise<void> {
    const { link, id } = this.#o;
    this.#running = false;
    this.#left = true;
    const job = this.#current?.job;
    if (this.#unrecorded !== null) await this.#recordOutcome();
    else if (job && this.#repoRoot !== null) await link.finish(job.id, id, 'interrupted', reason);
    else if (job) await link.defer(job.id, id, 'the worker shut down before the job started');
    await link.deregister(id);
  }

  /** One pass: sweep expired parks, then claim and run at most one job. */
  async tick(): Promise<TickResult> {
    await this.#recordOutcome();
    await this.#sweep();
    await this.#o.betweenJobs();
    const repos = await this.#repos();
    if (this.#running && repos.join() !== this.#serving.join()) await this.#register(repos);
    const claimed = await this.#o.link.claim(this.#o.id, repos);
    if (!claimed) {
      await this.#o.link.heartbeat(this.#o.id);
      return 'idle';
    }
    await this.#run(claimed);
    return 'ran';
  }

  async #loop(): Promise<void> {
    let backoff = this.#o.pollMs;
    while (this.#running) {
      try {
        const result = await this.tick();
        backoff = this.#o.pollMs;
        if (result === 'idle' && this.#running) await this.#o.sleep(this.#o.pollMs);
      } catch (err) {
        this.#o.log(`loop error: ${err instanceof Error ? err.message : String(err)}`);
        await this.#o.sleep(backoff);
        backoff = Math.min(backoff * 2, 60_000);
      }
    }
  }

  async #repos(): Promise<string[]> {
    const { repos } = this.#o;
    return typeof repos === 'function' ? repos() : repos;
  }

  async #register(repos: string[]): Promise<void> {
    const { link, id, host } = this.#o;
    await link.register({ id, repos, host });
    this.#serving = repos;
    this.#o.log(`registered for ${repos.join(', ') || 'no repo yet'}`);
  }

  async #run(claimed: ClaimedJob): Promise<void> {
    const { link, id: workerId } = this.#o;
    const { job, resume } = claimed;
    this.#current = claimed;
    this.#o.stamp?.setContext({ jobId: job.id, workerId });
    this.#o.log(`${resume ? 'resuming' : 'running'} ${job.id} (${job.title})`);
    const { now, log } = this.#o;
    const hold = new JobHold({ jobId: job.id, ask: () => link.heartbeat(workerId), now, log });
    const beat = setInterval(() => void hold.beat(), this.#o.heartbeatMs);

    try {
      const outcome = await this.#outcomeOf(claimed, hold);
      if (this.#left) return; // the worker has already told the queue what became of it
      const { lost } = hold;
      const record = lost === null ? outcome : () => this.#letGo(job.id, lost);
      this.#unrecorded = { jobId: job.id, record };
      await this.#recordOutcome();
    } finally {
      clearInterval(beat);
      this.#o.stamp?.setContext(null);
      this.#current = null;
      this.#repoRoot = null;
    }
  }

  /** Make one job ready and run it to a park or a finish. Returns what tells the queue how it went. */
  async #outcomeOf(claimed: ClaimedJob, hold: JobHold): Promise<Outcome['record']> {
    const { link, id: workerId } = this.#o;
    const { job, resume } = claimed;
    let run: JobRun;
    try {
      run = await this.#openJob(claimed, hold);
    } catch (err) {
      const isDown = err instanceof WorkspaceOutage || isOutage(err);
      if (!isDown) return this.#stoppedBy(job.id, err);
      return () => this.#putOff(job.id, err instanceof WorkspaceOutage ? err.message : credentialFault(err));
    }

    try {
      if (this.#left || hold.lost !== null) return async () => {}; // given back, or lost, while it was being made ready
      this.#repoRoot = run.repoRoot;
      const { listener } = run;
      const report = resume
        ? await listener.resume(job.input, this.#questionFor(claimed, resume, run.repoRoot), resume.answer, resume.by)
        : await listener.commission(job.input);
      const parked = listener.handOffParked(job.id);
      if (parked) {
        return async () => {
          await link.park(job.id, workerId, parked);
          this.#o.log(`${job.id} parked: ${parked.question}`);
        };
      }
      const { blockers } = report;
      return blockers.length > 0 ? () => this.#finish(job.id, 'failed', summarize(blockers)) : () => this.#finish(job.id, 'done');
    } catch (err) {
      return this.#stoppedBy(job.id, err);
    } finally {
      await run.release();
    }
  }

  /** The end of a job that threw: for a person to act on when it was refused, else a failure. */
  #stoppedBy(jobId: string, err: unknown): Outcome['record'] {
    const message = err instanceof Error ? err.message : String(err);
    if (!(err instanceof CredentialRefusal || err instanceof WorkspaceRefusal)) return () => this.#finish(jobId, 'failed', message.slice(0, 500));
    return async () => {
      await this.#finish(jobId, 'blocked', message);
      await this.#recordBounce(jobId, message);
    };
  }

  /** Hand a job back to be tried later, because something it needs is down. */
  async #putOff(jobId: string, reason: string): Promise<void> {
    const outcome = await this.#o.link.defer(jobId, this.#o.id, reason);
    if (outcome === 'blocked') await this.#recordBounce(jobId, reason);
    this.#o.log(`${jobId} ${outcome}: ${reason}`);
  }

  /** The end of a run whose job is no longer this worker's. */
  async #letGo(jobId: string, reason: Error): Promise<void> {
    await this.#o.link.letGo(jobId, this.#o.id);
    this.#o.log(`${jobId} stopped: ${reason.message}`);
  }

  async #finish(jobId: string, outcome: JobOutcome, detail?: string): Promise<void> {
    await this.#o.link.finish(jobId, this.#o.id, outcome, detail);
    this.#o.log(`${jobId} ${outcome}${detail === undefined ? '' : `: ${detail}`}`);
  }

  /** Tell the queue how the last job went, if it does not know yet. */
  async #recordOutcome(): Promise<void> {
    if (this.#unrecorded === null) return;
    const { jobId, record } = this.#unrecorded;
    this.#o.stamp?.setContext({ jobId, workerId: this.#o.id });
    try {
      await record();
      this.#unrecorded = null;
    } finally {
      this.#o.stamp?.setContext(null);
    }
  }

  /** The question a resumed run is told it asked, with what it can no longer count on. */
  #questionFor({ job }: ClaimedJob, resume: JobResume, repoRoot: string): string {
    const lost = lostParkedWork(job.id, resume, { workerId: this.#o.id, repoRoot });
    if (lost === null) return resume.question;
    this.#o.log(`${job.id}: ${lost}`);
    return `${resume.question}\n(${lost})`;
  }

  /** Close parks nobody answered in time. The queue has blocked each job; the log says what became of its question. */
  async #sweep(): Promise<void> {
    const now = this.#o.now();
    for (const job of await this.#o.link.sweepExpiredParks(now)) {
      this.#o.stamp?.setContext({ jobId: job.id, workerId: this.#o.id });
      try {
        await closeUnanswered(this.#o.store, job.id, now);
      } finally {
        this.#o.stamp?.setContext(null);
      }
      this.#o.log(`${job.id} blocked: brief unanswered past its deadline`);
    }
  }

  /** Put in the log why a job was handed back to its operator. */
  async #recordBounce(jobId: string, question: string): Promise<void> {
    await this.#o.store.append({
      type: 'blocked',
      at: this.#o.now(),
      goalId: jobId,
      brief: { question, options: ['bounce'], links: [jobId], deadlineMs: 0, onTimeout: 'park' },
      resolution: 'bounce',
    });
  }
}

function summarize(blockers: string[]): string {
  const text = blockers.join(' · ');
  return text.length > 500 ? `${text.slice(0, 497)}...` : text;
}
