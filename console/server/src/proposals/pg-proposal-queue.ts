/**
 * The proposal queue on Postgres (ADR-055).
 *
 * The queue is a projection of the event log, so what makes a decision happen
 * once is not a row but a lock: every change reads the proposals on record and
 * appends its events inside one transaction that holds the proposals lock. An
 * approval queues its job in that same transaction.
 */

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaEvents, corelliaJobs, corelliaRepos } from '../db/schema.js';
import {
  approvalEvent,
  approvedCommission,
  HOLD_EVERYTHING,
  mayStart,
  parseFactoryEvent,
  PROPOSAL_EVENTS,
  projectProposals,
  refuseDecision,
  rejectionEvent,
  resolutionEvents,
  triage,
  triageEvents,
  TRIAGE_ACTOR,
  withdrawalEvents,
  type Candidate,
  type CommissionEdits,
  type FactoryEvent,
  type JobRecord,
  type Proposal,
  type ProposalRecord,
  type Subject,
  type Triage,
  type TriagePolicy,
} from '../factory.js';
import { enqueueJob } from '../jobs/pg-job-queue.js';
import { readyRepo } from './ready-repos.js';

type Tx = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];
type MergeObserved = Extract<FactoryEvent, { type: 'merge-observed' }>;

export type DecisionResult =
  | { ok: true; record: ProposalRecord; job: JobRecord | null }
  | { ok: false; error: 'not-found' | 'conflict' | 'invalid'; message: string };

/** Who decides, and which version of the proposal they read. */
export interface Decider {
  /** Recorded as the decision's author. */
  by: string;
  /** The GitHub login the job is commissioned by; absent for the operator token. */
  login?: string | undefined;
  revision: number;
}

/** The advisory lock that puts proposal changes in one line (arbitrary, fixed). */
const PROPOSALS_LOCK = 0x636f7270;

export class PgProposalQueue {
  readonly #db: NodePgDatabase;
  readonly #policy: TriagePolicy;
  readonly #now: () => number;

  constructor(pool: pg.Pool, opts: { policy?: TriagePolicy; now?: () => number } = {}) {
    this.#db = drizzle(pool);
    this.#policy = opts.policy ?? HOLD_EVERYTHING;
    this.#now = opts.now ?? Date.now;
  }

  /** Every proposal, oldest first. */
  list(): Promise<ProposalRecord[]> {
    return readRecords(this.#db);
  }

  async get(id: string): Promise<ProposalRecord | null> {
    return (await this.list()).find((r) => r.proposal.id === id) ?? null;
  }

  /** Put a sighting through triage. */
  offer(candidate: Candidate): Promise<Triage> {
    return this.#change((tx, records) => this.#triage(tx, records, candidate));
  }

  /**
   * Record a merge and offer the refresh it calls for, if any. `since` is the sha
   * the change was computed from; when somebody recorded a merge meanwhile, this
   * one is already covered or out of date and nothing happens.
   */
  observeMerge(since: string | null, merge: Omit<MergeObserved, 'type' | 'at' | 'goalId'>, refresh: Candidate | null): Promise<Triage | null> {
    return this.#change(async (tx, records) => {
      if ((await lastMerge(tx, merge.repo)) !== since) return null;
      await append(tx, [{ type: 'merge-observed', at: this.#now(), goalId: `repo:${merge.repo}`, ...merge }]);
      return refresh === null ? null : this.#triage(tx, records, refresh);
    });
  }

  /** The head of `repo`'s default branch when a merge was last recorded. */
  lastMerge(repo: string): Promise<string | null> {
    return lastMerge(this.#db, repo);
  }

  /** Withdraw the open proposal about `subject`: what prompted it is gone. */
  withdraw(subject: Subject, reason: string): Promise<void> {
    return this.#change((tx, records) => append(tx, withdrawalEvents(subject, reason, records, this.#now())));
  }

  /** Withdraw as {@link withdraw} does, and let the same evidence count as new if the problem returns. */
  resolve(subject: Subject, reason: string): Promise<void> {
    return this.#change((tx, records) => append(tx, resolutionEvents(subject, reason, records, this.#now())));
  }

  accept(id: string, who: Decider, edits: CommissionEdits = {}): Promise<DecisionResult> {
    return this.#change(async (tx, records) => {
      const record = records.find((r) => r.proposal.id === id);
      if (record === undefined) return unknown(id);
      const refusal = refuseDecision(record, who.revision);
      return refusal ?? this.#approve(tx, record, who, edits);
    });
  }

  reject(id: string, who: Decider, reason: string): Promise<DecisionResult> {
    return this.#change(async (tx, records) => {
      const record = records.find((r) => r.proposal.id === id);
      if (record === undefined) return unknown(id);
      const refusal = refuseDecision(record, who.revision);
      if (refusal !== null) return refusal;
      await append(tx, [rejectionEvent(record, who.by, this.#now(), reason)]);
      return decided(tx, id, null);
    });
  }

  /** Queue the open proposals the operator's policy lets start without a person. Returns the job ids. */
  startAllowed(): Promise<string[]> {
    return this.#change(async (tx, records) => {
      const started: string[] = [];
      for (const record of records) {
        const reason = mayStart(record, this.#policy, this.#now());
        if (reason === null) continue;
        const result = await this.#approve(tx, record, { by: TRIAGE_ACTOR, revision: record.revision }, {}, reason);
        if (result.ok) started.push(result.job!.id);
      }
      return started;
    });
  }

  async #triage(tx: Tx, records: ProposalRecord[], candidate: Candidate): Promise<Triage> {
    const context = { records, jobs: await jobStates(tx, records), policy: this.#policy, now: this.#now() };
    const verdict = triage(candidate, context);
    await append(tx, triageEvents(candidate, verdict, context));
    return verdict;
  }

  async #approve(tx: Tx, record: ProposalRecord, who: Decider, edits: CommissionEdits, reason?: string): Promise<DecisionResult> {
    const { orgId, jobKind } = record.proposal;
    const repo = await workableRepo(tx, record.proposal);
    if (repo === null) return { ok: false, error: 'conflict', message: `${record.proposal.repo ?? 'no repo'} is not enabled for work` };
    const approved = approvedCommission(record, edits);
    if (!approved.ok) return approved;
    const opts = {
      kind: jobKind ?? 'product',
      ...(orgId === undefined ? {} : { orgId }),
      ...(who.login === undefined ? {} : { commissionedBy: who.login }),
    };
    const queued = await enqueueJob(tx, approved.commission, repo, opts, this.#now());
    if (!queued.ok) return queued;
    await append(tx, [approvalEvent(record, who.by, this.#now(), reason)]);
    return decided(tx, record.proposal.id, queued.job);
  }

  #change<T>(change: (tx: Tx, records: ProposalRecord[]) => Promise<T>): Promise<T> {
    return this.#db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${PROPOSALS_LOCK})`);
      return change(tx, await readRecords(tx));
    });
  }
}

/** The proposal as the log now shows it. */
async function decided(tx: Tx, id: string, job: JobRecord | null): Promise<DecisionResult> {
  return { ok: true, record: (await readRecords(tx)).find((r) => r.proposal.id === id)!, job };
}

function unknown(id: string): DecisionResult {
  return { ok: false, error: 'not-found', message: `no proposal ${id}` };
}

async function readRecords(db: Pick<Tx, 'select'>): Promise<ProposalRecord[]> {
  const rows = await db
    .select({ payload: corelliaEvents.payload })
    .from(corelliaEvents)
    .where(inArray(corelliaEvents.type, [...PROPOSAL_EVENTS]))
    .orderBy(asc(corelliaEvents.id));
  return projectProposals(rows.map((r) => parseFactoryEvent(r.payload)).filter((e) => e !== null));
}

async function append(tx: Tx, events: FactoryEvent[]): Promise<void> {
  if (events.length === 0) return;
  const rows = await tx
    .insert(corelliaEvents)
    .values(events.map((e) => ({ at: e.at, goalId: e.goalId, type: e.type, payload: e })))
    .returning({ id: corelliaEvents.id });
  for (const { id } of rows) await tx.execute(sql`SELECT pg_notify('corellia_events', json_build_object('id', ${id}::bigint, 'job', null)::text)`);
}

async function jobStates(tx: Tx, records: ProposalRecord[]): Promise<Map<string, JobRecord['state']>> {
  const ids = records.filter((r) => r.state === 'approved').map((r) => r.proposal.commission.id);
  if (ids.length === 0) return new Map();
  const rows = await tx.select({ id: corelliaJobs.id, state: corelliaJobs.state }).from(corelliaJobs).where(inArray(corelliaJobs.id, ids));
  return new Map(rows.map((r) => [r.id, r.state]));
}

async function lastMerge(db: Pick<Tx, 'select'>, repo: string): Promise<string | null> {
  const [row] = await db
    .select({ payload: corelliaEvents.payload })
    .from(corelliaEvents)
    .where(and(eq(corelliaEvents.type, 'merge-observed'), eq(corelliaEvents.goalId, `repo:${repo}`)))
    .orderBy(desc(corelliaEvents.id))
    .limit(1);
  const event = row ? parseFactoryEvent(row.payload) : null;
  return event?.type === 'merge-observed' ? event.sha : null;
}

/**
 * The proposal's repo as its job must name it, or null when no job may run there.
 * A registered repo must be ready and still the org's; only a proposal no org
 * owns may name an unregistered one.
 */
async function workableRepo(tx: Tx, { repo, orgId }: Proposal): Promise<string | null> {
  if (repo === null) return null;
  const ready = await readyRepo(tx, repo);
  if (ready !== null) return orgId === undefined || ready.orgId === orgId ? ready.repo : null;
  if (orgId !== undefined) return null;
  const [registered] = await tx.select({ slug: corelliaRepos.slug }).from(corelliaRepos).where(sql`lower(${corelliaRepos.slug}) = lower(${repo})`);
  return registered === undefined ? repo : null;
}
