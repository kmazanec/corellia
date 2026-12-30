/**
 * The live read-model: the event log folded into a {@link JobIndex} and a
 * {@link PullRequestIndex}, joined with the job queue's rows and the repo registry,
 * kept current by pulling.
 *
 * {@link ReadModel.subscribeJobs} gives the id of every job whose view changed,
 * from a new event, a changed queue row, or a new reason to wait. A subscriber is
 * told that a job moved, and reads what it wants of it from the model.
 *
 * Pulling works against any source. Where Postgres notifications arrive
 * (`corellia_events`, `corellia_jobs`), they only call {@link ReadModel.sync}
 * early; the log and the rows stay the single source of progress.
 */

import type { EventSource } from '../events/event-source.js';
import type { CommissionInput, HoldReporter, JobHold, JobKind, JobQueue, JobRecord, WorkerRecord } from '../factory.js';
import type { RegisteredRepo, RepoRegistry } from '../settings/repo-registry.js';
import { JobIndex } from './job-index.js';
import { jobView, type JobView } from './job-view.js';
import { PullRequestIndex } from './pull-request-index.js';

export type JobSubscriber = (jobId: string) => void;

const PAGE = 1000;

export class ReadModel {
  readonly index = new JobIndex();
  readonly pullRequests = new PullRequestIndex();
  readonly #source: EventSource;
  readonly #queue: (JobQueue & HoldReporter) | undefined;
  readonly #registry: Pick<RepoRegistry, 'list'> | undefined;
  readonly #jobSubscribers = new Set<JobSubscriber>();
  #records = new Map<string, JobRecord>();
  #holds = new Map<string, JobHold>();
  #workers: WorkerRecord[] = [];
  #repos: RegisteredRepo[] = [];
  #cursor = 0;
  #syncing: Promise<void> | null = null;
  #again = false;
  #timer: NodeJS.Timeout | null = null;

  constructor(source: EventSource, queue?: JobQueue & HoldReporter, registry?: Pick<RepoRegistry, 'list'>) {
    this.#source = source;
    this.#queue = queue;
    this.#registry = registry;
  }

  /** The highest `seq` indexed so far. */
  get cursor(): number {
    return this.#cursor;
  }

  /** Every job, most recently active first. */
  jobs(): JobView[] {
    const ids = new Set([...this.index.jobs().map((j) => j.jobId), ...this.#records.keys()]);
    return [...ids]
      .map((id) => this.job(id)!)
      .sort((a, b) => b.lastEventAt - a.lastEventAt || b.lastSeq - a.lastSeq || a.jobId.localeCompare(b.jobId));
  }

  job(jobId: string): JobView | undefined {
    return jobView(this.index.job(jobId), this.#records.get(jobId), this.#holds.get(jobId));
  }

  /** What a job was commissioned with, when it came through the queue. */
  commission(jobId: string): CommissionInput | undefined {
    return this.#records.get(jobId)?.input;
  }

  kind(jobId: string): JobKind | undefined {
    return this.#records.get(jobId)?.kind;
  }

  workers(): WorkerRecord[] {
    return this.#workers;
  }

  /** Every repo in the registry, whatever its status. */
  repos(): RegisteredRepo[] {
    return this.#repos;
  }

  /**
   * Bring the model up to date. A call while a pull is running schedules one
   * more pull after it, so a notification never lands between two pulls unseen.
   */
  sync(): Promise<void> {
    if (this.#syncing) {
      this.#again = true;
      return this.#syncing;
    }
    this.#syncing = (async () => {
      do {
        this.#again = false;
        await this.#pull();
      } while (this.#again);
    })().finally(() => {
      this.#syncing = null;
    });
    return this.#syncing;
  }

  subscribeJobs(fn: JobSubscriber): () => void {
    this.#jobSubscribers.add(fn);
    return () => this.#jobSubscribers.delete(fn);
  }

  /** Sync now, then every `intervalMs` until {@link stop}. */
  async start(intervalMs: number): Promise<void> {
    await this.sync();
    this.#timer = setInterval(() => {
      this.sync().catch((err: unknown) => {
        console.error('[console] read-model sync failed:', err);
      });
    }, intervalMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    await this.#syncing;
    await this.#source.close();
  }

  async #pull(): Promise<void> {
    const changed = new Set<string>();
    for (let page = await this.#source.next(PAGE); page.length > 0; page = await this.#source.next(PAGE)) {
      for (const stored of page) {
        this.#cursor = Math.max(this.#cursor, stored.seq);
        const jobId = this.index.ingest(stored);
        if (jobId === null) continue;
        changed.add(jobId);
        this.pullRequests.ingest(jobId, stored);
      }
    }
    if (this.#queue) {
      const [records, workers] = await Promise.all([this.#queue.list(), this.#queue.workers()]);
      const next = new Map(records.map((r) => [r.id, r]));
      for (const r of records) {
        if (this.#records.get(r.id)?.updatedAt !== r.updatedAt) changed.add(r.id);
      }
      this.#records = next;
      this.#workers = workers;
      for (const jobId of await this.#pullHolds(this.#queue)) changed.add(jobId);
    }
    if (this.#registry) this.#repos = await this.#registry.list();
    for (const jobId of changed) this.#tell(jobId);
  }

  /** Ask why queued jobs are waiting. Returns the jobs whose reason changed. */
  async #pullHolds(queue: HoldReporter): Promise<string[]> {
    const queued = [...this.#records.values()].filter((r) => r.state === 'queued').map((r) => r.id);
    const holds = new Map(queued.length === 0 ? [] : (await queue.holds()).map((h) => [h.jobId, h]));
    const before = this.#holds;
    this.#holds = holds;
    return queued.filter((id) => before.get(id)?.reason !== holds.get(id)?.reason);
  }

  #tell(jobId: string): void {
    for (const fn of this.#jobSubscribers) {
      try {
        fn(jobId);
      } catch (err) {
        console.error('[console] subscriber failed:', err);
      }
    }
  }
}
