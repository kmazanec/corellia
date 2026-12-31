/**
 * What orgs' jobs have spent, on Postgres (ADR-063). A job is settled in the
 * transaction that stops it: one `corellia_spend` row for the run, and, when its
 * org is billed, one `corellia_usage_outbox` row for what the billing provider is
 * owed. Neither can exist without the other, or without the stop.
 */

import { randomUUID } from 'node:crypto';
import type pg from 'pg';

import { parseFactoryEvent } from '../contract/event-parser.js';
import type { FactoryEvent } from '../contract/events.js';
import { debitedUsd } from '../engine/tree-spend.js';
import { measuredUsd } from '../eventlog/tree-spend.js';
import { toMicros, withMarkup } from './micro-dollars.js';
import type { JobRow } from './pg-job-rows.js';

/**
 * Settle each job in `stopped`: what its tree has spent is kept on its row, for
 * its next run's ceiling, and whatever of that is beyond what earlier runs
 * settled counts against its org's caps from `now`.
 *
 * `cutShort` says the factory ended the run rather than the job: its worker was
 * lost or shut down, or an outage put the job off. The org is not billed for it,
 * because the run delivered nothing and stopping was not the org's doing.
 */
export async function settleSpend(c: pg.ClientBase, stopped: readonly JobRow[], now: number, { cutShort }: { cutShort: boolean }): Promise<void> {
  for (const job of stopped) {
    const calls = await modelCalls(c, job.id);
    const spent = toMicros(debitedUsd(calls.map((call) => call.event)));
    await c.query('UPDATE corellia_jobs SET spent_micros = $2 WHERE id = $1', [job.id, spent]);
    if (job.org_id === null) continue;
    const cost = spent - (await settledCost(c, job.id));
    if (cost <= 0) continue;
    const billed = cutShort ? 0 : billedCost(job, calls, cost);
    const charged = withMarkup(billed, job.markup_bps);
    // Its own count, because a deferral gives the job's attempt back and the number would come round again.
    const { rows } = await c.query<{ run: number }>(
      `INSERT INTO corellia_spend (job_id, run, org_id, user_id, key_source, cost_micros, counted_micros, charged_micros, markup_bps, at)
       SELECT $1, COALESCE(max(run), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9 FROM corellia_spend WHERE job_id = $1
       RETURNING run`,
      [job.id, job.org_id, job.commissioned_by_id, job.key_source, cost, cost - billed + charged, charged, job.markup_bps, now],
    );
    if (charged > 0) await oweUsage(c, job, rows[0]!.run, charged, now);
  }
}

/** The id of the last event in the log. */
export async function lastEventId(c: pg.ClientBase): Promise<number> {
  const { rows } = await c.query<{ id: string }>('SELECT COALESCE(max(id), 0) AS id FROM corellia_events');
  return Number(rows[0]!.id);
}

interface ModelCall {
  eventId: number;
  workerId: string | null;
  event: FactoryEvent;
}

/** Every call in the job's log that cost tokens. */
async function modelCalls(c: pg.ClientBase, jobId: string): Promise<ModelCall[]> {
  const { rows } = await c.query<{ id: string; worker_id: string | null; payload: unknown }>(
    `SELECT id, worker_id, payload FROM corellia_events WHERE job_id = $1 AND payload ? 'usage' ORDER BY id`,
    [jobId],
  );
  return rows.flatMap((r) => {
    const event = parseFactoryEvent(r.payload);
    return event ? [{ eventId: Number(r.id), workerId: r.worker_id, event }] : [];
  });
}

async function settledCost(c: pg.ClientBase, jobId: string): Promise<number> {
  const { rows } = await c.query<{ sum: string }>('SELECT COALESCE(sum(cost_micros), 0) AS sum FROM corellia_spend WHERE job_id = $1', [jobId]);
  return Number(rows[0]!.sum);
}

/**
 * What this run cost that its org pays for: the calls its own worker logged since
 * the terms were recorded, at the price the provider reported. A call with no
 * reported price is never charged, and nothing is charged that `unsettled` does
 * not cover, so no dollar is billed twice.
 */
function billedCost(job: JobRow, calls: readonly ModelCall[], unsettled: number): number {
  if (job.billed_to === null || job.billed_from === null) return 0;
  const from = Number(job.billed_from);
  const own = calls.filter((call) => call.eventId > from && call.workerId === job.worker_id);
  return Math.min(unsettled, toMicros(measuredUsd(own.map((call) => call.event))));
}

/** Owe the billing provider one report of usage, under an identifier that never changes. */
async function oweUsage(c: pg.ClientBase, job: JobRow, run: number, micros: number, now: number): Promise<void> {
  await c.query(
    `INSERT INTO corellia_usage_outbox (id, job_id, run, org_id, customer_id, amount_micros, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [randomUUID(), job.id, run, job.org_id, job.billed_to, micros, now],
  );
}
