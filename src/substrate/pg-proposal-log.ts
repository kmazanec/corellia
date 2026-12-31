/**
 * Reading proposals back from the log on Postgres (ADR-055).
 *
 * `projectProposals` defines what the log says of a proposal. This gives the same
 * answer from what decides it alone: the filing, the last update, and the first
 * decision. So a proposal costs the same to read however often it was updated,
 * and a reader who names repos or ids touches nobody else's.
 */

import type pg from 'pg';

import { parseFactoryEvent } from '../contract/event-parser.js';
import { placeKey, projectProposals, RESOLVED, type Place, type ProposalRecord } from '../triage/proposal-records.js';

/** `placeKey` of the proposal in a `proposal-filed` payload. */
const PLACE = `(coalesce(payload #>> '{proposal,orgId}', '') || '/' || coalesce(payload #>> '{proposal,repoId}', payload #>> '{proposal,repo}', ''))`;

/** The indexes that keep {@link readProposals} to the rows it needs. */
export const PROPOSAL_LOG_DDL = [
  `CREATE INDEX IF NOT EXISTS corellia_events_proposal_place ON corellia_events (${PLACE}) WHERE type = 'proposal-filed'`,
  `CREATE INDEX IF NOT EXISTS corellia_events_signal_id ON corellia_events ((payload ->> 'signalId')) WHERE type = 'signal-received'`,
];

/** Which proposals to read. A member left out does not narrow. */
export interface ProposalFilter {
  ids?: readonly string[];
  /** Only these repos', each under its org. */
  places?: readonly Place[];
  state?: ProposalRecord['state'];
  /** Only so many of the newest. */
  newest?: number;
}

/** The proposals `filter` lets through, oldest first. */
export async function readProposals(c: pg.Pool | pg.ClientBase, filter: ProposalFilter = {}): Promise<ProposalRecord[]> {
  const { rows } = await c.query<{ filed: unknown; updated: unknown; decided: unknown; updates: number; resolved: boolean }>(
    `WITH filed AS (
       SELECT id, goal_id, payload, ${PLACE} AS place
       FROM corellia_events
       WHERE type = 'proposal-filed'
         AND ($1::text[] IS NULL OR goal_id = ANY ($1))
         AND ($2::text[] IS NULL OR ${PLACE} = ANY ($2))
     )
     SELECT f.payload AS filed, u.payload AS updated, d.payload AS decided, n.updates, r.resolved
     FROM filed f
     LEFT JOIN LATERAL (
       SELECT payload FROM corellia_events e
       WHERE e.goal_id = f.goal_id AND e.type = 'proposal-decided'
       ORDER BY e.id LIMIT 1
     ) d ON true
     LEFT JOIN LATERAL (
       SELECT payload FROM corellia_events e
       WHERE e.goal_id = f.goal_id AND e.type = 'proposal-updated'
       ORDER BY e.id DESC LIMIT 1
     ) u ON true
     CROSS JOIN LATERAL (
       SELECT count(*)::int AS updates FROM corellia_events e
       WHERE e.goal_id = f.goal_id AND e.type = 'proposal-updated'
     ) n
     CROSS JOIN LATERAL (
       SELECT EXISTS (
         SELECT FROM corellia_events e
         WHERE e.type = 'signal-received' AND e.id > f.id
           AND e.payload ->> 'signalId' = f.place || ':' || coalesce(f.payload #>> '{proposal,dedupeKey}', '') || '@${RESOLVED}'
       ) AS resolved
     ) r
     WHERE NOT EXISTS (SELECT FROM corellia_events e WHERE e.goal_id = f.goal_id AND e.type = 'proposal-filed' AND e.id < f.id)
       AND ($3::text IS NULL OR coalesce(d.payload ->> 'decision', 'open') = $3)
     ORDER BY f.id DESC
     LIMIT $4`,
    [filter.ids ?? null, filter.places?.map(placeKey) ?? null, filter.state ?? null, filter.newest ?? null],
  );
  return rows.reverse().flatMap(({ filed, updated, decided, updates, resolved }) => {
    const events = [filed, updated, decided].map(parseFactoryEvent).filter((e) => e !== null);
    return projectProposals(events).map((record) => ({ ...record, revision: 1 + updates, resolved }));
  });
}

/** How often each of these proposals was filed or updated after `since`, by its id. */
export async function proposalChanges(c: pg.Pool | pg.ClientBase, ids: readonly string[], since: number): Promise<Map<string, number>> {
  const { rows } = await c.query<{ id: string; changes: number }>(
    `SELECT goal_id AS id, count(*)::int AS changes FROM corellia_events
     WHERE goal_id = ANY ($1) AND type IN ('proposal-filed', 'proposal-updated') AND at > $2
     GROUP BY goal_id`,
    [ids, since],
  );
  return new Map(rows.map((r) => [r.id, r.changes]));
}
