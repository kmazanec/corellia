/** Requires a live Postgres (DATABASE_URL); the suite is skipped without one. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';

import type { FactoryEvent } from '../../src/contract/events.js';
import { appendEvent, ensureEventSchema } from '../../src/substrate/pg-event-store.js';
import { proposalChanges, readProposals } from '../../src/substrate/pg-proposal-log.js';
import { approvalEvent, rejectionEvent } from '../../src/triage/decisions.js';
import { placeKey, projectProposals } from '../../src/triage/proposal-records.js';
import { issueProposal } from '../../src/triage/signal-proposals.js';
import { HOLD_EVERYTHING, resolutionEvents, triage, triageEvents } from '../../src/triage/triage.js';
import { isolatedPool } from './pg-schema.js';

const DB_URL = process.env['DATABASE_URL'];
const WIDGETS = { repo: 'acme/widgets', repoId: '70', orgId: '7' };
/** One repo per way of telling repos apart: another id under the same name, another org, no id, and no org. */
const REPOS = [WIDGETS, { ...WIDGETS, repoId: '71' }, { ...WIDGETS, orgId: '8' }, { ...WIDGETS, repoId: null }, { ...WIDGETS, repoId: null, orgId: null }];

describe.skipIf(!DB_URL)('reading proposals back from the log', () => {
  let pool: pg.Pool;
  let drop: () => Promise<void>;
  const events: FactoryEvent[] = [];

  beforeAll(async () => {
    ({ pool, drop } = await isolatedPool(DB_URL!, 'proposals'));
    await ensureEventSchema(pool);
    let now = 1_000;
    const add = async (added: FactoryEvent[]): Promise<void> => {
      for (const e of added) await appendEvent(pool, e);
      events.push(...added);
    };
    for (let round = 0; round < 6; round++) {
      for (const [at, ref] of REPOS.entries()) {
        now += 1;
        const candidate = issueProposal(ref, 'corellia', { number: round % 2, title: 'Broken', body: `Round ${round}` });
        const records = projectProposals(events);
        const verdict = triage(candidate, { records, jobs: new Map(), changes: new Map(), policy: HOLD_EVERYTHING, now });
        await add(triageEvents(candidate, verdict, now));
        const open = projectProposals(events).filter((r) => r.state === 'open' && placeKey(r.proposal) === placeKey(candidate));
        if (round === 3 && at % 2 === 0) await add([rejectionEvent(open[0]!, 'ada', now, 'no')]);
        if (round === 4 && at % 2 === 1) await add([approvalEvent(open[0]!, 'ada', now)]);
        if (round === 4 && at === 0) await add(resolutionEvents(candidate, 'over', projectProposals(events), now));
      }
    }
  });
  afterAll(async () => {
    await drop();
  });

  it('gives what the projection of the whole log gives, narrowed as asked', async () => {
    const all = projectProposals(events);
    expect(new Set(all.map((r) => r.state)).size).toBe(3);
    expect(all.some((r) => r.revision > 2) && all.some((r) => r.resolved)).toBe(true);
    expect(await readProposals(pool)).toEqual(all);
    expect(await readProposals(pool, { newest: 3 })).toEqual(all.slice(-3));
    for (const state of ['open', 'approved', 'rejected'] as const) expect(await readProposals(pool, { state }), state).toEqual(all.filter((r) => r.state === state));
    const { id } = all[2]!.proposal;
    expect(await readProposals(pool, { ids: [id, 'nobody'] })).toEqual([all[2]]);
    for (const { proposal } of all) {
      expect(await readProposals(pool, { places: [proposal] })).toEqual(all.filter((r) => placeKey(r.proposal) === placeKey(proposal)));
    }
    expect(await readProposals(pool, { places: [] })).toEqual([]);
  });

  it('counts how often each changed since a moment', async () => {
    const changed = (since: number) => events.filter((e) => (e.type === 'proposal-filed' || e.type === 'proposal-updated') && e.at > since);
    const ids = projectProposals(events).map((r) => r.proposal.id);
    const since = 1_015;
    const expected = new Map<string, number>();
    for (const e of changed(since)) expected.set(e.goalId, (expected.get(e.goalId) ?? 0) + 1);
    expect(await proposalChanges(pool, ids, since)).toEqual(expected);
  });
});
