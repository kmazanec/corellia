/**
 * What a person tells the factory about one of its pull requests from the console
 * (ADR-066): to leave it alone, or to go on, with more dollars if they say so.
 *
 * It is recorded under the job that opened the pull request, where the watch finds
 * it. A look that was being made meanwhile starts over once it sees the new word,
 * and a revision queued in the same moment is taken back by the look that follows.
 */

import type pg from 'pg';

import { appendEvent, parsePullRequestUrl, readPullRequests, type FactoryEvent, type JobQueue, type PullRequestRecord } from '../factory.js';
import { underRepoTerms } from '../settings/job-terms.js';
import { unfundable } from '../settings/spend-caps.js';
import { readKnown } from './known-pull-request.js';
import type { PullRequestFollower } from './pull-request-follower.js';

export type Told = { ok: true } | { ok: false; error: 'not-found' | 'ended' | 'refused'; message: string };

export interface Resuming {
  by: string;
  /** Dollars to add to what may be spent on it. */
  allowUsd?: number | undefined;
  /** Whether whoever asks may be told what the org spends. */
  seesSpend: boolean;
}

export class PullRequestDirections {
  readonly #pool: pg.Pool;
  readonly #queue: Pick<JobQueue, 'cancel'>;
  readonly #lookAgain: (url: string) => void;
  readonly #now: () => number;

  constructor(deps: {
    pool: pg.Pool;
    queue: Pick<JobQueue, 'cancel'>;
    /** Have the watch look at a pull request soon, without waiting for it. */
    lookAgain: (url: string) => void;
    now?: () => number;
  }) {
    this.#pool = deps.pool;
    this.#queue = deps.queue;
    this.#lookAgain = deps.lookAgain;
    this.#now = deps.now ?? Date.now;
  }

  /** Leave it alone. A revision no worker has started on is withdrawn; one that is running finishes. */
  async stop(url: string, by: string): Promise<Told> {
    const record = await this.#open(url);
    if ('ok' in record) return record;
    await this.#record(record, { action: 'stop', by });
    const last = record.revisions.at(-1);
    if (last !== undefined) await this.#queue.cancel(last.jobId);
    this.#lookAgain(url);
    return { ok: true };
  }

  /** Go on with it. Dollars are given on the terms a commission of that much would be. */
  async resume(url: string, { by, allowUsd, seesSpend }: Resuming): Promise<Told> {
    const record = await this.#open(url);
    if ('ok' in record) return record;
    const problem = await this.#whyNotResume(url, allowUsd, seesSpend);
    if (problem !== null) return { ok: false, error: 'refused', message: problem };
    await this.#record(record, { action: 'resume', by, ...(allowUsd === undefined ? {} : { allowUsd }) });
    this.#lookAgain(url);
    return { ok: true };
  }

  async #open(url: string): Promise<PullRequestRecord | Extract<Told, { ok: false }>> {
    const [record] = await readPullRequests(this.#pool, { urls: [url] });
    if (record === undefined) return { ok: false, error: 'not-found', message: 'no such pull request' };
    if (record.conclusion !== null) return { ok: false, error: 'ended', message: `this pull request was ${record.conclusion.is}, so there is nothing left to do on it` };
    return record;
  }

  async #whyNotResume(url: string, allowUsd: number | undefined, seesSpend: boolean): Promise<string | null> {
    const known = await readKnown(this.#pool, url);
    if (known === null) return 'its repo takes no jobs now: an admin of the repo and its org can enable it again';
    const { repo, origin } = known;
    if (!repo.followPullRequests) return `the factory is not set to follow pull requests on ${repo.repo}: an admin can turn that on in the repo's settings`;
    if (allowUsd === undefined) return null;
    const job = underRepoTerms({ ...origin.input, spendCeilingUsd: allowUsd }, repo.repo, repo);
    if ('problem' in job) return job.problem;
    const { orgId, commissionedBy, commissionedById } = origin;
    return orgId === null ? null : unfundable(this.#pool, { orgId, commissionedBy, commissionedById, input: job.input, seesSpend }, this.#now());
  }

  async #record({ pullRequest: { url, openedBy } }: PullRequestRecord, direction: Pick<Extract<FactoryEvent, { type: 'pr-directed' }>, 'action' | 'by' | 'allowUsd'>): Promise<void> {
    await appendEvent(this.#pool, { type: 'pr-directed', at: this.#now(), goalId: openedBy, url, ...direction }, { jobId: openedBy, workerId: null });
  }
}

/** Looks through the watch that GitHub's deliveries go to, as one about the pull request would. Without a watch, nothing looks. */
export function lookThrough(follower: PullRequestFollower | undefined): (url: string) => void {
  return (url) => {
    const place = parsePullRequestUrl(url);
    if (place === null) return;
    // One that fails is made up for by the next look at every open pull request.
    void follower?.handle('pull_request', { repository: { full_name: place.repo }, pull_request: { number: place.number } }).catch(() => {});
  };
}
