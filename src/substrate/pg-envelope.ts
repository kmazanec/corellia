/**
 * Standing envelopes on Postgres (ADR-056): one `corellia_envelope` row per
 * repo, charged from the event log in the transaction that stops a job.
 */

import type pg from 'pg';

import type { EnvelopeTerms } from '../contract/jobs.js';
import { parseFactoryEvent } from '../contract/event-parser.js';
import { measuredUsd } from '../eventlog/tree-spend.js';
import type { JobRow } from './pg-job-rows.js';
import { charge, newEnvelope, openWindow, withTerms, type Envelope } from './standing-envelope.js';

interface EnvelopeRow {
  repo: string;
  limit_usd: number;
  spent_usd: number;
  period_ms: string | null;
  period_start: string;
}

function envelopeFromRow(r: EnvelopeRow): Envelope {
  return {
    limitUsd: r.limit_usd,
    spentUsd: r.spent_usd,
    periodMs: r.period_ms === null ? null : Number(r.period_ms),
    periodStart: Number(r.period_start),
  };
}

/** The envelopes of `repos`, each in the window open at `now`. */
export async function openEnvelopes(c: pg.ClientBase | pg.Pool, repos: string[], now: number): Promise<Map<string, Envelope>> {
  const { rows } = await c.query<EnvelopeRow>('SELECT * FROM corellia_envelope WHERE repo = ANY($1)', [repos]);
  return new Map(rows.map((r) => [r.repo, openWindow(envelopeFromRow(r), now)]));
}

/**
 * Charge each improvement job in `stopped` for what its tree has spent since
 * it was last charged. The job row remembers the total already charged, so a
 * job that stops several times (parked, resumed, its worker lost) pays for
 * every dollar once.
 */
export async function settleEnvelopes(c: pg.PoolClient, stopped: JobRow[], now: number): Promise<void> {
  for (const job of stopped) {
    if (job.kind !== 'improvement') continue;
    const total = await spentByTree(c, job.id);
    const owed = total - job.envelope_usd;
    if (owed <= 0) continue;
    await rewriteEnvelope(c, job.repo, (envelope) => charge(envelope, owed, now));
    await c.query('UPDATE corellia_jobs SET envelope_usd = $2 WHERE id = $1', [job.id, total]);
  }
}

export async function setEnvelopeTerms(c: pg.PoolClient, repo: string, terms: EnvelopeTerms, now: number): Promise<void> {
  const fresh = newEnvelope(terms, now);
  const inserted = await c.query(
    `INSERT INTO corellia_envelope (repo, limit_usd, spent_usd, period_ms, period_start)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (repo) DO NOTHING`,
    [repo, fresh.limitUsd, fresh.spentUsd, fresh.periodMs, fresh.periodStart],
  );
  if (!inserted.rowCount) await rewriteEnvelope(c, repo, (envelope) => withTerms(envelope, terms, now));
}

/** Replace a repo's envelope with `next` of it, under a row lock. A repo without one is left alone. */
async function rewriteEnvelope(c: pg.PoolClient, repo: string, next: (envelope: Envelope) => Envelope): Promise<void> {
  const { rows } = await c.query<EnvelopeRow>('SELECT * FROM corellia_envelope WHERE repo = $1 FOR UPDATE', [repo]);
  if (!rows[0]) return;
  const e = next(envelopeFromRow(rows[0]));
  await c.query(
    'UPDATE corellia_envelope SET limit_usd = $2, spent_usd = $3, period_ms = $4, period_start = $5 WHERE repo = $1',
    [repo, e.limitUsd, e.spentUsd, e.periodMs, e.periodStart],
  );
}

/** The measured spend of the tree rooted at `rootId`, from the shared event log. */
async function spentByTree(c: pg.PoolClient, rootId: string): Promise<number> {
  const { rows } = await c.query<{ payload: unknown }>(
    `SELECT payload FROM corellia_events
     WHERE (goal_id = $1 OR starts_with(goal_id, $1 || '/')) AND payload ? 'usage'`,
    [rootId],
  );
  return measuredUsd(rows.flatMap((r) => parseFactoryEvent(r.payload) ?? []));
}
