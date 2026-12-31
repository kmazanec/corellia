/**
 * The finding channel (ADR-055): what finished jobs noticed and were not asked
 * to fix, read from the log and offered to triage.
 */

import { and, asc, eq, gte, inArray, ne } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { corelliaEvents, corelliaJobs } from '../db/schema.js';
import { findingProposal, parseFactoryEvent, proposableFindings } from '../factory.js';
import type { PgProposalQueue } from '../proposals/pg-proposal-queue.js';

/** How far back a control plane that was away still collects findings. */
const LOOK_BACK_MS = 7 * 86_400_000;

export class FindingChannel {
  readonly #db: NodePgDatabase;
  readonly #proposals: PgProposalQueue;
  readonly #now: () => number;
  /** Jobs whose findings have all been answered for. Forgetting them costs a repeat that triage recognises. */
  readonly #settled = new Set<string>();

  constructor(deps: { db: NodePgDatabase; proposals: PgProposalQueue; now: () => number }) {
    this.#db = deps.db;
    this.#proposals = deps.proposals;
    this.#now = deps.now;
  }

  async collect(): Promise<void> {
    const { id, title, repo, repoId, orgId } = corelliaJobs;
    const finished = await this.#db
      .select({ id, title, repo, repoId, orgId })
      .from(corelliaJobs)
      .where(and(eq(corelliaJobs.state, 'done'), ne(corelliaJobs.kind, 'maintenance'), gte(corelliaJobs.updatedAt, this.#now() - LOOK_BACK_MS)))
      .orderBy(asc(corelliaJobs.updatedAt));
    for (const job of finished) {
      if (this.#settled.has(job.id)) continue;
      const outcomes = [];
      for (const finding of proposableFindings(job.id, await this.#eventsOf(job.id))) {
        outcomes.push(await this.#proposals.offer(findingProposal(job, job, finding)));
      }
      if (outcomes.every((o) => o.outcome !== 'reject' || o.final)) this.#settled.add(job.id);
    }
  }

  async #eventsOf(jobId: string) {
    const rows = await this.#db
      .select({ payload: corelliaEvents.payload })
      .from(corelliaEvents)
      .where(and(eq(corelliaEvents.jobId, jobId), inArray(corelliaEvents.type, ['emitted', 'judge-verdict'])))
      .orderBy(asc(corelliaEvents.id));
    return rows.map((r) => parseFactoryEvent(r.payload)).filter((e) => e !== null);
  }
}
