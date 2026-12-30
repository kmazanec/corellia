/**
 * The control plane's side of the job queue on Postgres. Workers take the other
 * side (`PgWorkerLink` in the factory) over the same rows, and both queue a job
 * through the factory's `insertJob`. Each change notifies `corellia_jobs`, like
 * the worker side does.
 */

import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaJobs, corelliaWorkers } from '../db/schema.js';
import {
  insertJob,
  pgText,
  PgWorkerLink,
  type CommissionInput,
  type EnqueueOptions,
  type HoldReporter,
  type JobCommandResult,
  type JobHold,
  type JobQueue,
  type JobRecord,
  type JobState,
  type WorkerRecord,
} from '../factory.js';

type Db = NodePgDatabase;

export class PgJobQueue implements JobQueue, HoldReporter {
  readonly #pool: pg.Pool;
  readonly #db: Db;
  readonly #now: () => number;
  /** The claim rules live with the workers' side; asking it is what keeps the two from disagreeing. */
  readonly #claims: HoldReporter;

  constructor(pool: pg.Pool, opts: { now?: () => number } = {}) {
    this.#pool = pool;
    this.#db = drizzle(pool);
    this.#now = opts.now ?? (() => Date.now());
    this.#claims = new PgWorkerLink(pool, { now: this.#now });
  }

  enqueue(input: CommissionInput, repo: string, opts: EnqueueOptions = {}): Promise<JobCommandResult> {
    return insertJob(this.#pool, input, repo, opts, this.#now());
  }

  answer(jobId: string, answer: string, by?: string): Promise<JobCommandResult> {
    return this.#transition(jobId, 'parked', { state: 'queued', answer: pgText(answer), answeredBy: by ?? null });
  }

  cancel(jobId: string): Promise<JobCommandResult> {
    return this.#transition(jobId, 'queued', { state: 'cancelled', detail: 'cancelled by the operator', affinityWorkerId: null });
  }

  async get(jobId: string): Promise<JobRecord | null> {
    const [row] = await this.#db.select().from(corelliaJobs).where(eq(corelliaJobs.id, jobId));
    return row ?? null;
  }

  list(): Promise<JobRecord[]> {
    return this.#db.select().from(corelliaJobs).orderBy(asc(corelliaJobs.createdAt), asc(corelliaJobs.id));
  }

  workers(): Promise<WorkerRecord[]> {
    return this.#db.select().from(corelliaWorkers).orderBy(asc(corelliaWorkers.id));
  }

  holds(): Promise<JobHold[]> {
    return this.#claims.holds();
  }

  /** Move a job out of `from` with `patch`, or say why it could not move. */
  async #transition(jobId: string, from: JobState, patch: Partial<typeof corelliaJobs.$inferInsert>): Promise<JobCommandResult> {
    return this.#db.transaction(async (tx) => {
      const [row] = await tx
        .update(corelliaJobs)
        .set({ ...patch, updatedAt: this.#now() })
        .where(and(eq(corelliaJobs.id, jobId), eq(corelliaJobs.state, from)))
        .returning();
      if (row) {
        await notify(tx, row.id);
        return { ok: true, job: row };
      }
      const [current] = await tx.select({ state: corelliaJobs.state }).from(corelliaJobs).where(eq(corelliaJobs.id, jobId));
      return current
        ? { ok: false, error: 'conflict', message: `job ${jobId} is ${current.state}, not ${from}` }
        : { ok: false, error: 'not-found', message: `no job ${jobId}` };
    });
  }
}

function notify(tx: Pick<Db, 'execute'>, jobId: string): Promise<unknown> {
  return tx.execute(sql`SELECT pg_notify('corellia_jobs', ${jobId})`);
}
