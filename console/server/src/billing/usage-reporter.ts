/**
 * Reports to the billing provider what orgs owe (ADR-063).
 *
 * The workers write one outbox row for each run they charge for, in the
 * transaction that settles it, so nothing owed is lost with a process. This is
 * the other end: it sends each row until the provider has it. Every attempt
 * carries the row's own identifier, which the provider counts once.
 *
 * The provider remembers an identifier for a limited time. A row whose first
 * attempt may have arrived is therefore not sent again once that time is nearly
 * up: charging an org twice is worse than charging it late. It is marked
 * unconfirmed for the operator to look up.
 */

import { and, asc, eq, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaUsageOutbox } from '../db/schema.js';
import { BillingRefused, type BillingProvider } from './provider.js';

/** The advisory-lock key that lets one replica report at a time (arbitrary, fixed). */
const REPORT_LOCK = 0x636f7235;
const BATCH = 100;
const FIRST_RETRY_MS = 60_000;
const LAST_RETRY_MS = 6 * 60 * 60_000;

type OwedUsage = typeof corelliaUsageOutbox.$inferSelect;

export interface OutstandingUsage {
  /** Rows the provider has not counted yet, and why the last one that failed did. */
  waiting: { count: number; micros: number; lastError: string | null };
  /** Rows that may or may not have been counted, which will not be sent again. */
  unconfirmed: Array<{ id: string; jobId: string; orgId: string; customerId: string; micros: number; sentAt: number }>;
}

export class UsageReporter {
  readonly #pool: pg.Pool;
  readonly #db: NodePgDatabase;
  readonly #provider: BillingProvider;
  readonly #now: () => number;

  constructor({ pool, provider, now }: { pool: pg.Pool; provider: BillingProvider; now: () => number }) {
    this.#pool = pool;
    this.#db = drizzle(pool);
    this.#provider = provider;
    this.#now = now;
  }

  /** Send everything that is due. Does nothing while another replica is at it. */
  async report(): Promise<void> {
    const c = await this.#pool.connect();
    let locked = false;
    try {
      locked = (await c.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [REPORT_LOCK])).rows[0]!.locked;
      if (locked) await this.#reportDue();
    } finally {
      if (locked) await c.query('SELECT pg_advisory_unlock($1)', [REPORT_LOCK]).catch(() => {});
      c.release();
    }
  }

  async outstanding(): Promise<OutstandingUsage> {
    const table = corelliaUsageOutbox;
    const [totals] = await this.#db
      .select({ count: sql<number>`count(*)::int`, micros: sql<number>`COALESCE(sum(${table.amountMicros}), 0)::float8` })
      .from(table)
      .where(WAITING);
    const [failed] = await this.#db.select({ lastError: table.lastError }).from(table).where(and(WAITING, isNotNull(table.lastError))).orderBy(asc(table.nextTryAt)).limit(1);
    const unconfirmed = await this.#db.select().from(table).where(isNotNull(table.unconfirmedAt)).orderBy(asc(table.createdAt)).limit(BATCH);
    return {
      waiting: { ...totals!, lastError: failed?.lastError ?? null },
      unconfirmed: unconfirmed.map((row) => ({ id: row.id, jobId: row.jobId, orgId: row.orgId, customerId: row.customerId, micros: row.amountMicros, sentAt: row.sentAt! })),
    };
  }

  // ── internals ─────────────────────────────────────────────────────────────

  async #reportDue(): Promise<void> {
    const due = await this.#db
      .select()
      .from(corelliaUsageOutbox)
      .where(and(WAITING, lte(corelliaUsageOutbox.nextTryAt, this.#now())))
      .orderBy(asc(corelliaUsageOutbox.createdAt))
      .limit(BATCH);
    if (due.length === 0) return;
    // A provider that is not set up to be told anything has not been sent anything.
    await this.#provider.check();
    for (const row of due) await this.#send(row);
  }

  async #send(row: OwedUsage): Promise<void> {
    const now = this.#now();
    if (row.sentAt !== null && now - row.sentAt > this.#provider.repeatWindowMs) return this.#update(row, { unconfirmedAt: now });

    // Written before sending: a crash in between must leave the attempt on record.
    await this.#update(row, { sentAt: row.sentAt ?? now, attempts: row.attempts + 1, nextTryAt: now + retryAfter(row.attempts) });
    try {
      await this.#provider.report({ id: row.id, customerId: row.customerId, micros: row.amountMicros });
    } catch (err) {
      const lastError = err instanceof Error ? err.message : 'unknown error';
      // A refusal proves this attempt was not counted, and says nothing about an earlier one.
      return this.#update(row, { lastError, ...(err instanceof BillingRefused ? { sentAt: row.sentAt } : {}) });
    }
    await this.#update(row, { reportedAt: this.#now(), lastError: null });
  }

  async #update(row: OwedUsage, change: Partial<OwedUsage>): Promise<void> {
    await this.#db.update(corelliaUsageOutbox).set(change).where(eq(corelliaUsageOutbox.id, row.id));
  }
}

const WAITING = and(isNull(corelliaUsageOutbox.reportedAt), isNull(corelliaUsageOutbox.unconfirmedAt));

const retryAfter = (attempts: number): number => Math.min(FIRST_RETRY_MS * 2 ** attempts, LAST_RETRY_MS);
