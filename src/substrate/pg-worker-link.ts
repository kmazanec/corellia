/**
 * The worker's side of the job queue on Postgres (ADR-051).
 *
 * The factory owns the queue's tables ({@link ensureJobSchema}); the control
 * plane writes the same rows through its own client. Every mutation notifies
 * `corellia_jobs` with the job id, so control planes can refresh without
 * polling.
 *
 * One transaction-scoped advisory lock serialises every change to which jobs
 * are running: claims, parks, and finishes. A claim reads the whole running
 * set and the standing envelopes, applies the shared rules
 * (`claim-rules.ts`, ADR-056), and writes its pick, so two workers never act
 * on the same reading. Claims are rare enough that one lock is cheap.
 *
 * It also serves the improvement loop's side of the queue: an improvement job
 * is charged to its repo's envelope in the transaction that stops it. So is
 * every org's job to its org's spend caps and, when the org is billed for it, to
 * the usage the billing provider is owed (ADR-063).
 */

import type pg from 'pg';

import type { CommissionInput } from '../contract/brief.js';
import {
  JOB_LEASE_MS,
  MAX_JOB_ATTEMPTS,
  type ClaimedJob,
  type EnvelopeTerms,
  type HoldReporter,
  type ImprovementMint,
  type ImprovementQueue,
  type JobBrief,
  type JobHold,
  type JobOutcome,
  type JobRecord,
  type WorkerLink,
} from '../contract/jobs.js';
import type { BilledTerms, ModelKeySource } from '../contract/credentials.js';
import { boundByBudgets, explainHolds, markupOn, mintRefusal, nextJobFor, resumeOf } from './claim-rules.js';
import { ensureControlPlaneSchema } from './control-plane-schema.js';
import { nextTryAt, outOfTries } from './deferral.js';
import { coveredRepos, readClaimFacts, readRegistry } from './pg-claim-facts.js';
import { openEnvelopes, setEnvelopeTerms, settleEnvelopes } from './pg-envelope.js';
import { jobFromRow, notifyJob, type JobRow } from './pg-job-rows.js';
import { openPool } from './pg-pool.js';
import { lastEventId, settleSpend } from './pg-spend-ledger.js';
import { pgJson, pgText } from './pg-text.js';
import { grantedMicros } from './spend-caps.js';

/**
 * The queue's own tables. Idempotent. `envelope_usd` is what a job has been
 * charged to its repo's standing envelope so far; `resume` the answer a running
 * job was claimed with; `deferrals` and `not_before` how an outage put it off.
 * The rest of the money columns are about the last claim (ADR-063):
 * `granted_micros` is the ceiling it was given, `markup_bps` the markup its org
 * pays on what it spends, and `billed_to` the billing provider's customer who
 * pays for the calls logged after event `billed_from`, or null when nobody does.
 */
export const JOBS_DDL = [
  `CREATE TABLE IF NOT EXISTS corellia_jobs (
     id                 text    PRIMARY KEY,
     repo               text    NOT NULL,
     title              text    NOT NULL,
     input              jsonb   NOT NULL,
     state              text    NOT NULL,
     created_at         bigint  NOT NULL,
     updated_at         bigint  NOT NULL,
     worker_id          text,
     affinity_worker_id text,
     lease_until        bigint,
     attempts           integer NOT NULL DEFAULT 0,
     brief              jsonb,
     answer             text,
     detail             text
   )`,
  `ALTER TABLE corellia_jobs
     ADD COLUMN IF NOT EXISTS kind            text NOT NULL DEFAULT 'product',
     ADD COLUMN IF NOT EXISTS org_id          text,
     ADD COLUMN IF NOT EXISTS commissioned_by text,
     ADD COLUMN IF NOT EXISTS answered_by     text,
     ADD COLUMN IF NOT EXISTS key_source      text,
     ADD COLUMN IF NOT EXISTS envelope_usd    double precision NOT NULL DEFAULT 0,
     ADD COLUMN IF NOT EXISTS resume          jsonb,
     ADD COLUMN IF NOT EXISTS deferrals       integer NOT NULL DEFAULT 0,
     ADD COLUMN IF NOT EXISTS not_before      bigint,
     ADD COLUMN IF NOT EXISTS granted_micros  bigint,
     ADD COLUMN IF NOT EXISTS markup_bps      integer NOT NULL DEFAULT 0,
     ADD COLUMN IF NOT EXISTS billed_to       text,
     ADD COLUMN IF NOT EXISTS billed_from     bigint`,
  `CREATE INDEX IF NOT EXISTS corellia_jobs_claim ON corellia_jobs (repo, state, created_at)`,
  `CREATE TABLE IF NOT EXISTS corellia_workers (
     id             text    PRIMARY KEY,
     repos          text[]  NOT NULL,
     host           text    NOT NULL,
     started_at     bigint  NOT NULL,
     last_seen_at   bigint  NOT NULL,
     current_job_id text
   )`,
];

/** Give a job that goes back to the queue the answer it was claimed with, and its preference for the worker it parked on. */
const ANSWER_RESTORED = `
  brief = CASE WHEN resume IS NOT NULL
    THEN jsonb_build_object('question', resume->>'question', 'options', '[]'::jsonb, 'deadline', 0) END,
  answer = resume->>'answer', answered_by = resume->>'by', affinity_worker_id = resume->>'parkedOn', resume = NULL`;

/** Where a job goes when its worker, and not the job, ended the run. */
const CUT_SHORT: ReadonlySet<JobRecord['state']> = new Set(['interrupted', 'queued']);

/** The advisory-lock key that serialises changes to the running set (arbitrary, fixed). */
const CLAIM_LOCK = 0x636f7231;

/** Create the tables the queue uses, including the control plane's registry and envelopes that a claim reads. Safe for every process to run at start. */
export async function ensureJobSchema(pool: pg.Pool): Promise<void> {
  for (const ddl of JOBS_DDL) await pool.query(ddl);
  await ensureControlPlaneSchema(pool);
}

export class PgWorkerLink implements WorkerLink, ImprovementQueue, HoldReporter {
  readonly #pool: pg.Pool;
  readonly #ownsPool: boolean;
  readonly #now: () => number;

  constructor(connectionStringOrPool: string | pg.Pool, opts: { now?: () => number } = {}) {
    this.#ownsPool = typeof connectionStringOrPool === 'string';
    this.#pool = typeof connectionStringOrPool === 'string' ? openPool(connectionStringOrPool) : connectionStringOrPool;
    this.#now = opts.now ?? (() => Date.now());
  }

  ensureSchema(): Promise<void> {
    return ensureJobSchema(this.#pool);
  }

  async close(): Promise<void> {
    if (this.#ownsPool) await this.#pool.end();
  }

  async register(worker: { id: string; repos: string[]; host: string }): Promise<void> {
    const now = this.#now();
    await this.#pool.query(
      `INSERT INTO corellia_workers (id, repos, host, started_at, last_seen_at, current_job_id)
       VALUES ($1, $2, $3, $4, $4, NULL)
       ON CONFLICT (id) DO UPDATE SET repos = $2, host = $3, started_at = $4, last_seen_at = $4, current_job_id = NULL`,
      [worker.id, worker.repos, worker.host, now],
    );
  }

  async deregister(workerId: string): Promise<void> {
    await this.#pool.query('DELETE FROM corellia_workers WHERE id = $1', [workerId]);
  }

  async heartbeat(workerId: string): Promise<boolean> {
    const now = this.#now();
    // The job row before the worker row, the order claims and finishes lock them in.
    return this.#tx(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `UPDATE corellia_jobs SET lease_until = $2, updated_at = $3
         WHERE id = (SELECT current_job_id FROM corellia_workers WHERE id = $1)
           AND worker_id = $1 AND state = 'running'
         RETURNING id`,
        [workerId, now + JOB_LEASE_MS, now],
      );
      await c.query('UPDATE corellia_workers SET last_seen_at = $2 WHERE id = $1', [workerId, now]);
      for (const r of rows) await notifyJob(c, r.id);
      return rows.length > 0;
    });
  }

  async claim(workerId: string, repos: string[]): Promise<ClaimedJob | null> {
    const now = this.#now();
    return this.#locked(async (c) => {
      const covered = await coveredRepos(c, repos);
      await this.#releaseLapsed(c, covered, now);

      const facts = await readClaimFacts(c, now, covered);
      const pick = nextJobFor({ id: workerId, repos }, facts);
      if (!pick) return null;

      const resume = resumeOf(pick);
      const { input } = boundByBudgets(pick, facts);
      const { rows } = await c.query<JobRow>(
        `UPDATE corellia_jobs
         SET state = 'running', worker_id = $2, affinity_worker_id = NULL, lease_until = $3,
             attempts = attempts + 1, brief = NULL, answer = NULL, answered_by = NULL, resume = $5, detail = NULL,
             not_before = NULL, key_source = NULL, granted_micros = $6, markup_bps = $7, billed_to = NULL, billed_from = NULL,
             updated_at = $4
         WHERE id = $1 RETURNING *`,
        [pick.id, workerId, now + JOB_LEASE_MS, now, resume && pgJson(resume), grantedMicros(input), markupOn(pick, facts)],
      );
      await c.query('UPDATE corellia_workers SET current_job_id = $2, last_seen_at = $3 WHERE id = $1', [workerId, pick.id, now]);
      await notifyJob(c, pick.id);
      return { job: { ...jobFromRow(rows[0]!), input }, resume };
    });
  }

  async park(jobId: string, workerId: string, brief: JobBrief): Promise<void> {
    const now = this.#now();
    await this.#stopHeld(jobId, workerId, now, (c) =>
      c.query<JobRow>(
        `UPDATE corellia_jobs
         SET state = 'parked', brief = $3, affinity_worker_id = $2, lease_until = NULL, resume = NULL,
             deferrals = 0, updated_at = $4
         WHERE id = $1 AND worker_id = $2 AND state = 'running' RETURNING *`,
        [jobId, workerId, pgJson(brief), now],
      ),
    );
  }

  async finish(jobId: string, workerId: string, outcome: JobOutcome, detail?: string): Promise<void> {
    const now = this.#now();
    await this.#stopHeld(jobId, workerId, now, (c) =>
      c.query<JobRow>(
        `UPDATE corellia_jobs
         SET state = $3, detail = $4, lease_until = NULL, affinity_worker_id = NULL, resume = NULL, updated_at = $5
         WHERE id = $1 AND worker_id = $2 AND state = 'running' RETURNING *`,
        [jobId, workerId, outcome, detail === undefined ? null : pgText(detail), now],
      ),
    );
  }

  async defer(jobId: string, workerId: string, reason: string): Promise<'deferred' | 'blocked'> {
    const now = this.#now();
    const { rows } = await this.#pool.query<Pick<JobRow, 'deferrals'>>(
      `SELECT deferrals FROM corellia_jobs WHERE id = $1 AND worker_id = $2 AND state = 'running'`,
      [jobId, workerId],
    );
    if (rows[0] === undefined) return 'deferred'; // no longer this worker's to put off
    const until = nextTryAt(rows[0].deferrals, now);
    if (until === null) {
      await this.finish(jobId, workerId, 'blocked', outOfTries(reason));
      return 'blocked';
    }
    await this.#stopHeld(jobId, workerId, now, (c) =>
      c.query<JobRow>(
        `UPDATE corellia_jobs
         SET state = 'queued', ${ANSWER_RESTORED}, detail = $3, not_before = $4, deferrals = deferrals + 1,
             attempts = attempts - 1, lease_until = NULL, updated_at = $5
         WHERE id = $1 AND worker_id = $2 AND state = 'running' RETURNING *`,
        [jobId, workerId, pgText(reason), until, now],
      ),
    );
    return 'deferred';
  }

  async letGo(jobId: string, workerId: string): Promise<void> {
    const now = this.#now();
    await this.#locked(async (c) => {
      await this.#settleLate(c, jobId, now);
      await c.query('UPDATE corellia_workers SET current_job_id = NULL WHERE id = $1 AND current_job_id = $2', [workerId, jobId]);
    });
  }

  /**
   * Record whose model key the held job runs on (ADR-053) and, when its org is
   * billed for that, the terms (ADR-063). The org pays for the calls the job
   * makes from here on, never for ones already in the log.
   */
  async recordKeySource(jobId: string, workerId: string, source: ModelKeySource, billed?: BilledTerms): Promise<void> {
    await this.#tx(async (c) => {
      const res = await c.query(
        `UPDATE corellia_jobs SET key_source = $3, markup_bps = $4, billed_to = $5, billed_from = $6
         WHERE id = $1 AND worker_id = $2 AND state = 'running'`,
        [jobId, workerId, source, billed?.markupBps ?? 0, billed?.customerId ?? null, billed ? await lastEventId(c) : null],
      );
      if (res.rowCount) await notifyJob(c, jobId);
    });
  }

  async sweepExpiredParks(now: number): Promise<JobRecord[]> {
    return this.#tx(async (c) => {
      const { rows } = await c.query<JobRow>(
        `UPDATE corellia_jobs
         SET state = 'blocked', affinity_worker_id = NULL, updated_at = $1,
             detail = 'brief unanswered past its deadline'
         WHERE state = 'parked' AND (brief->>'deadline')::bigint <= $1
         RETURNING *`,
        [now],
      );
      for (const r of rows) await notifyJob(c, r.id);
      return rows.map(jobFromRow);
    });
  }

  // ── ImprovementQueue ──────────────────────────────────────────────────────

  mintImprovement(origin: JobRecord, commission: CommissionInput, factoryRepo: string): Promise<ImprovementMint> {
    const now = this.#now();
    return this.#tx(async (c) => {
      const orgId = (await readRegistry(c, [factoryRepo])).get(factoryRepo)?.orgId ?? null;
      const hasEnvelope = (await openEnvelopes(c, [factoryRepo], now)).has(factoryRepo);
      const refusal = mintRefusal(origin, { orgId, hasEnvelope });
      if (refusal) return refusal;

      const added = await c.query(
        `INSERT INTO corellia_jobs (id, repo, title, input, state, created_at, updated_at, kind, org_id)
         VALUES ($1, $2, $3, $4, 'queued', $5, $5, 'improvement', $6) ON CONFLICT (id) DO NOTHING`,
        [commission.id, factoryRepo, pgText(commission.title), pgJson(commission), now, orgId],
      );
      if (!added.rowCount) return 'already-queued';
      await notifyJob(c, commission.id);
      return 'queued';
    });
  }

  setEnvelope(repo: string, terms: EnvelopeTerms): Promise<void> {
    return this.#tx((c) => setEnvelopeTerms(c, repo, terms, this.#now()));
  }

  // ── HoldReporter ──────────────────────────────────────────────────────────

  async holds(): Promise<JobHold[]> {
    return explainHolds(await readClaimFacts(this.#pool, this.#now()));
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /**
   * Put jobs whose worker went silent back in the queue, or fail them once they
   * are out of claims. That includes jobs on other repos of an org with work
   * waiting here, because what they hold of its caps may be what it waits for.
   */
  async #releaseLapsed(c: pg.PoolClient, repos: string[], now: number): Promise<void> {
    const failed = await c.query<JobRow>(
      `UPDATE corellia_jobs
       SET state = 'failed', detail = 'lease lost after ' || attempts || ' claims', resume = NULL,
           lease_until = NULL, updated_at = $1
       WHERE state = 'running' AND lease_until < $1 AND attempts >= $2
       RETURNING *`,
      [now, MAX_JOB_ATTEMPTS],
    );
    const requeued = await c.query<JobRow>(
      `UPDATE corellia_jobs
       SET state = 'queued', ${ANSWER_RESTORED}, lease_until = NULL, updated_at = $1
       WHERE state = 'running' AND lease_until < $1
         AND (repo = ANY($2) OR org_id IN (SELECT org_id FROM corellia_jobs WHERE state = 'queued' AND repo = ANY($2)))
       RETURNING *`,
      [now, repos],
    );
    const released = [...failed.rows, ...requeued.rows];
    await settleEnvelopes(c, released, now);
    await settleSpend(c, released, now, { cutShort: true });
    for (const r of released) await notifyJob(c, r.id);
  }

  /** Apply `stop` to a job its worker still holds: charge what it spent and free the worker. */
  async #stopHeld(
    jobId: string,
    workerId: string,
    now: number,
    stop: (c: pg.PoolClient) => Promise<pg.QueryResult<JobRow>>,
  ): Promise<void> {
    await this.#locked(async (c) => {
      const { rows } = await stop(c);
      if (rows.length === 0) return this.#settleLate(c, jobId, now);
      await settleEnvelopes(c, rows, now);
      await settleSpend(c, rows, now, { cutShort: CUT_SHORT.has(rows[0]!.state) });
      await c.query('UPDATE corellia_workers SET current_job_id = NULL WHERE id = $1', [workerId]);
      await notifyJob(c, jobId);
    });
  }

  /**
   * Settle what a run logged after it lost the job. While another run has it, that
   * one's end settles both: settling here would take its calls so far out of its bill.
   */
  async #settleLate(c: pg.PoolClient, jobId: string, now: number): Promise<void> {
    const { rows } = await c.query<JobRow>(`SELECT * FROM corellia_jobs WHERE id = $1 AND state <> 'running'`, [jobId]);
    await settleEnvelopes(c, rows, now);
    await settleSpend(c, rows, now, { cutShort: true });
  }

  #locked<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    return this.#tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock($1)', [CLAIM_LOCK]);
      return fn(c);
    });
  }

  async #tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.#pool.connect();
    try {
      await c.query('BEGIN');
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
  }
}
