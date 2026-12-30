/**
 * The proposal queue on Postgres (ADR-055).
 *
 * The queue is a projection of the event log, so what makes a decision happen
 * once is not a row but a lock: every change reads the proposals it is about and
 * appends its events inside one transaction that holds the proposals lock. All
 * repos share the lock, so no change reads more than one repo's proposals under
 * it. An approval queues its job in that same transaction, under the terms a
 * commission on the repo would run under.
 */

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaEvents, corelliaJobs, corelliaRepos } from '../db/schema.js';
import {
  appendEvent,
  approvalEvent,
  approvedCommission,
  HOLD_EVERYTHING,
  HOUR_MS,
  insertJob,
  mayStart,
  parseFactoryEvent,
  proposalChanges,
  readProposals,
  refuseDecision,
  rejectionEvent,
  resolutionEvents,
  triage,
  triageEvents,
  TRIAGE_ACTOR,
  withdrawalEvents,
  type Candidate,
  type CommissionEdits,
  type CommissionInput,
  type FactoryEvent,
  type JobRecord,
  type Proposal,
  type ProposalFilter,
  type ProposalRecord,
  type Subject,
  type Triage,
  type TriagePolicy,
} from '../factory.js';
import { underRepoTerms, type JobTerms } from '../settings/job-terms.js';
import { unfundable } from '../settings/spend-caps.js';
import { readyRepo, readyRepoById, type ReadyRepo } from './ready-repos.js';

type Tx = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];
/** What a change to the queue works with: its transaction, and the proposals it is about as part of it. */
interface Change {
  client: pg.PoolClient;
  tx: Tx;
  records: ProposalRecord[];
  append(events: FactoryEvent[]): Promise<void>;
}
type MergeObserved = Extract<FactoryEvent, { type: 'merge-observed' }>;

export type DecisionResult =
  | { ok: true; record: ProposalRecord; job: JobRecord | null }
  | { ok: false; error: 'not-found' | 'conflict' | 'invalid'; message: string };

/** Who decides, and which version of the proposal they read. */
export interface Decider {
  /** Recorded as the decision's author. */
  by: string;
  /** Who the job is commissioned by; absent for the operator token. */
  user?: { id: string; login: string } | undefined;
  /** Whether a refusal may tell them what the org spends. */
  seesSpend: boolean;
  revision: number;
}

/** The advisory lock that puts proposal changes in one line (arbitrary, fixed). */
const PROPOSALS_LOCK = 0x636f7270;

export interface ProposalQueueOptions {
  policy?: TriagePolicy;
  /** Why an org's jobs have no model key to run on, or null when they have one. */
  keyProblem?: (orgId: string) => Promise<string | null>;
  now?: () => number;
}

export class PgProposalQueue {
  readonly #pool: pg.Pool;
  readonly #db: NodePgDatabase;
  readonly #o: Required<ProposalQueueOptions>;

  constructor(pool: pg.Pool, opts: ProposalQueueOptions = {}) {
    this.#pool = pool;
    this.#db = drizzle(pool);
    this.#o = { policy: HOLD_EVERYTHING, keyProblem: async () => null, now: Date.now, ...opts };
  }

  /** The proposals `filter` lets through, oldest first. */
  list(filter: ProposalFilter = {}): Promise<ProposalRecord[]> {
    return readProposals(this.#pool, filter);
  }

  async get(id: string): Promise<ProposalRecord | null> {
    return (await this.list({ ids: [id] }))[0] ?? null;
  }

  /** Put a sighting through triage. */
  offer(candidate: Candidate): Promise<Triage> {
    return this.#change({ places: [candidate] }, (change) => this.#triage(change, candidate));
  }

  /**
   * Record a merge and offer the refresh it calls for, if any. `since` is the sha
   * the change was computed from; when somebody recorded a merge meanwhile, this
   * one is already covered or out of date and nothing happens.
   */
  observeMerge(since: string | null, merge: Omit<MergeObserved, 'type' | 'at' | 'goalId'>, refresh: Candidate | null): Promise<Triage | null> {
    return this.#change({ places: refresh === null ? [] : [refresh] }, async (change) => {
      if ((await lastMerge(change.tx, merge.repo)) !== since) return null;
      await change.append([{ type: 'merge-observed', at: this.#o.now(), goalId: `repo:${merge.repo}`, ...merge }]);
      return refresh === null ? null : this.#triage(change, refresh);
    });
  }

  /** The head of `repo`'s default branch when a merge was last recorded. */
  lastMerge(repo: string): Promise<string | null> {
    return lastMerge(this.#db, repo);
  }

  /** Withdraw the open proposal about `subject`: what prompted it is gone. */
  withdraw(subject: Subject, reason: string): Promise<void> {
    return this.#change({ places: [subject], state: 'open' }, ({ records, append }) => append(withdrawalEvents(subject, reason, records, this.#o.now())));
  }

  /** Withdraw as {@link withdraw} does, and let the same evidence count as new if the problem returns. */
  resolve(subject: Subject, reason: string): Promise<void> {
    return this.#change({ places: [subject] }, ({ records, append }) => append(resolutionEvents(subject, reason, records, this.#o.now())));
  }

  async accept(id: string, who: Decider, edits: CommissionEdits = {}): Promise<DecisionResult> {
    const keyProblem = await this.#keyProblem((await this.get(id))?.proposal);
    return this.#change({ ids: [id] }, async (change) => {
      const [record] = change.records;
      if (record === undefined) return unknown(id);
      const refusal = refuseDecision(record, who.revision);
      if (refusal !== null) return refusal;
      if (keyProblem !== null) return { ok: false, error: 'invalid', message: keyProblem };
      return this.#approve(change, record, who, edits);
    });
  }

  reject(id: string, who: Decider, reason: string): Promise<DecisionResult> {
    return this.#change({ ids: [id] }, async ({ client, records, append }) => {
      const [record] = records;
      if (record === undefined) return unknown(id);
      const refusal = refuseDecision(record, who.revision);
      if (refusal !== null) return refusal;
      await append([rejectionEvent(record, who.by, this.#o.now(), reason)]);
      return decided(client, id, null);
    });
  }

  /** Queue the open proposals the operator's policy lets start without a person. Returns the job ids. */
  async startAllowed(): Promise<string[]> {
    const payable = new Set<string>();
    for (const record of await this.list({ state: 'open' })) {
      if (this.#mayStart(record) !== null && (await this.#keyProblem(record.proposal)) === null) payable.add(record.proposal.id);
    }
    if (payable.size === 0) return [];
    return this.#change({ ids: [...payable] }, async (change) => {
      const started: string[] = [];
      for (const record of change.records) {
        const reason = this.#mayStart(record);
        if (reason === null) continue;
        const result = await this.#approve(change, record, { by: TRIAGE_ACTOR, seesSpend: true, revision: record.revision }, {}, reason);
        if (result.ok) started.push(result.job!.id);
      }
      return started;
    });
  }

  #mayStart(record: ProposalRecord): string | null {
    return mayStart(record, this.#o.policy, this.#o.now());
  }

  /** Asked before the lock is taken, because a key may have to be checked with its provider. */
  async #keyProblem(proposal: Proposal | undefined): Promise<string | null> {
    return proposal?.orgId === undefined ? null : this.#o.keyProblem(proposal.orgId);
  }

  async #triage({ client, tx, records, append }: Change, candidate: Candidate): Promise<Triage> {
    const now = this.#o.now();
    const alike = records.filter((r) => r.proposal.dedupeKey === candidate.dedupeKey);
    const changes = await proposalChanges(client, alike.map((r) => r.proposal.id), now - HOUR_MS);
    const verdict = triage(candidate, { records, jobs: await jobStates(tx, alike), changes, policy: this.#o.policy, now });
    await append(triageEvents(candidate, verdict, now));
    return verdict;
  }

  async #approve({ client, tx, append }: Change, record: ProposalRecord, who: Decider, edits: CommissionEdits, reason?: string): Promise<DecisionResult> {
    const { orgId, jobKind } = record.proposal;
    const workable = await workableRepo(tx, record.proposal);
    if (workable === null) return { ok: false, error: 'conflict', message: `${record.proposal.repo ?? 'no repo'} is not enabled for work` };
    const { repo, repoId, terms } = workable;
    const approved = approvedCommission(record, edits);
    if (!approved.ok) return approved;
    const commission = edits.spendCeilingUsd === undefined ? withinCeiling(approved.commission, terms) : approved.commission;
    const job = terms === null ? { input: commission } : underRepoTerms(commission, repo, terms);
    if ('problem' in job) return { ok: false, error: 'invalid', message: job.problem };
    const { user, seesSpend } = who;
    const unqueued = { commissionedBy: user?.login ?? null, commissionedById: user?.id ?? null, input: job.input, seesSpend };
    const capped = orgId === undefined ? null : await unfundable(client, { orgId, ...unqueued }, this.#o.now());
    if (capped !== null) return { ok: false, error: 'invalid', message: capped };
    const opts = {
      kind: jobKind ?? 'product',
      ...(orgId === undefined ? {} : { orgId }),
      ...(repoId === null ? {} : { repoId }),
      ...(user === undefined ? {} : { commissionedBy: user.login, commissionedById: user.id }),
    };
    const queued = await insertJob(client, job.input, repo, opts, this.#o.now());
    if (!queued.ok) return queued;
    await append([approvalEvent(record, who.by, this.#o.now(), reason)]);
    return decided(client, record.proposal.id, queued.job);
  }

  /** Run `work` on the proposals `about` picks, alone among changes to the queue. */
  async #change<T>(about: ProposalFilter, work: (change: Change) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    const append = async (events: FactoryEvent[]): Promise<void> => {
      for (const event of events) await appendEvent(client, event);
    };
    try {
      return await drizzle(client).transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${PROPOSALS_LOCK})`);
        return work({ client, tx, append, records: await readProposals(client, about) });
      });
    } finally {
      client.release();
    }
  }
}

/** The factory prices its proposals without knowing the repo, so its figure gives way to the repo's ceiling. */
function withinCeiling(commission: CommissionInput, terms: JobTerms | null): CommissionInput {
  const ceilingUsd = terms?.ceilingUsd ?? null;
  if (ceilingUsd === null) return commission;
  return { ...commission, spendCeilingUsd: Math.min(commission.spendCeilingUsd ?? ceilingUsd, ceilingUsd) };
}

/** The proposal as the log now shows it. */
async function decided(client: pg.PoolClient, id: string, job: JobRecord | null): Promise<DecisionResult> {
  const [record] = await readProposals(client, { ids: [id] });
  return { ok: true, record: record!, job };
}

function unknown(id: string): DecisionResult {
  return { ok: false, error: 'not-found', message: `no proposal ${id}` };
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

/** Where a job may run: the repo as the job must name it, GitHub's id for it, and the terms its admins set. */
interface Workable {
  repo: string;
  repoId: string | null;
  terms: JobTerms | null;
}

/**
 * The repo a proposal is for, by the name it has now, or null when no job may run
 * there. An org's proposal needs its repo to be ready and still the org's. Only
 * one no org owns may name a repo that is not registered, which has no terms.
 */
async function workableRepo(tx: Tx, { repo, repoId, orgId }: Proposal): Promise<Workable | null> {
  if (repo === null) return null;
  const at = (ready: ReadyRepo): Workable => ({ repo: ready.repo, repoId: ready.repoId, terms: ready });
  if (orgId !== undefined || repoId !== undefined) {
    const ready = repoId === undefined ? null : await readyRepoById(tx, repoId);
    return ready !== null && (orgId === undefined || ready.orgId === orgId) ? at(ready) : null;
  }
  const ready = await readyRepo(tx, repo);
  if (ready !== null) return at(ready);
  const [registered] = await tx.select({ slug: corelliaRepos.slug }).from(corelliaRepos).where(sql`lower(${corelliaRepos.slug}) = lower(${repo})`);
  return registered === undefined ? { repo, repoId: null, terms: null } : null;
}
