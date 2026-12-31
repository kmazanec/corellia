/**
 * What a person tells the factory about one of its pull requests from the console
 * (ADR-066): to leave it alone, or to go on, with more dollars if they say so.
 *
 * It is recorded under the job that opened the pull request, where the watch finds
 * it. A look that is being made meanwhile is made again when it sees the new word, and
 * a revision queued in the same moment is taken back by the look that follows.
 */

import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { appendEvent, readPullRequests, type FactoryEvent, type PullRequestRecord } from '../factory.js';
import { underRepoTerms } from '../settings/job-terms.js';
import { unfundable } from '../settings/spend-caps.js';
import { readKnown } from './known-pull-request.js';
import { withdrawRevision } from './revision-job.js';

export type Told = { ok: true } | { ok: false; error: 'not-found' | 'ended' | 'refused'; message: string };

export interface Resuming {
  by: string;
  /** Their user id; null for the holder of the operator token, whom no cap applies to. */
  byId: string | null;
  /** Dollars to add to what may be spent on it. */
  allowUsd?: number | undefined;
  /** Whether whoever asks may be told what the org spends. */
  seesSpend: boolean;
}

export class PullRequestDirections {
  readonly #pool: pg.Pool;
  readonly #lookAgain: (url: string) => void;
  readonly #now: () => number;

  constructor(deps: {
    pool: pg.Pool;
    /** Have the watch look at a pull request soon, without waiting for it. */
    lookAgain: (url: string) => void;
    now?: () => number;
  }) {
    this.#pool = deps.pool;
    this.#lookAgain = deps.lookAgain;
    this.#now = deps.now ?? Date.now;
  }

  /** Leave it alone. A revision no worker has started on is withdrawn; one that is running stops before it pushes or answers. */
  async stop(url: string, by: string): Promise<Told> {
    const record = await this.#open(url);
    if ('ok' in record) return record;
    const client = await this.#pool.connect();
    try {
      await drizzle(client).transaction(async () => {
        const last = (await readKnown(client, url))?.last;
        if (last) await withdrawRevision(client, last, `${by} told the factory to leave the pull request alone`, this.#now());
        await this.#record(client, record, { action: 'stop', by });
      });
    } finally {
      client.release();
    }
    this.#lookAgain(url);
    return { ok: true };
  }

  /** Go on with it. Dollars are given on the terms a commission of that much would be. */
  async resume(url: string, resuming: Resuming): Promise<Told> {
    const record = await this.#open(url);
    if ('ok' in record) return record;
    const { by, allowUsd } = resuming;
    const problem = await this.#whyNotResume(url, resuming);
    if (problem !== null) return { ok: false, error: 'refused', message: problem };
    await this.#record(this.#pool, record, { action: 'resume', by, ...(allowUsd === undefined ? {} : { allowUsd }) });
    this.#lookAgain(url);
    return { ok: true };
  }

  async #open(url: string): Promise<PullRequestRecord | Extract<Told, { ok: false }>> {
    const [record] = await readPullRequests(this.#pool, { urls: [url] });
    if (record === undefined) return { ok: false, error: 'not-found', message: 'no such pull request' };
    if (record.conclusion !== null) return { ok: false, error: 'ended', message: `this pull request was ${record.conclusion.is}, so there is nothing left to do on it` };
    return record;
  }

  async #whyNotResume(url: string, { by, byId, allowUsd, seesSpend }: Resuming): Promise<string | null> {
    const known = await readKnown(this.#pool, url);
    if (known === null) return 'its repo is not enabled, so the factory does nothing on it: an admin of the repo and its org can enable it again';
    const { repo, origin, leftUsd } = known;
    if (!repo.followPullRequests) return `the factory is not set to follow pull requests on ${repo.repo}: an admin can turn that on in the repo's settings`;
    if (allowUsd === undefined) return null;
    if (leftUsd === null) return `what may be spent on this pull request is what the standing envelope of ${repo.repo} has left, and nothing can be added to it here`;
    const job = underRepoTerms({ ...origin.input, spendCeilingUsd: allowUsd }, repo.repo, repo);
    if ('problem' in job) return job.problem;
    if (origin.orgId === null) return null;
    // The jobs count against the cap of whoever the first was for. Whoever has them run must have as much left to give.
    const { orgId } = origin;
    for (const { commissionedBy, commissionedById } of [origin, { commissionedBy: by, commissionedById: byId }]) {
      const capped = await unfundable(this.#pool, { orgId, commissionedBy, commissionedById, input: job.input, seesSpend }, this.#now());
      if (capped !== null) return capped;
    }
    return null;
  }

  async #record(c: pg.Pool | pg.PoolClient, { pullRequest: { url, openedBy } }: PullRequestRecord, direction: Pick<Extract<FactoryEvent, { type: 'pr-directed' }>, 'action' | 'by' | 'allowUsd'>): Promise<void> {
    await appendEvent(c, { type: 'pr-directed', at: this.#now(), goalId: openedBy, url, ...direction }, { jobId: openedBy, workerId: null });
  }
}
