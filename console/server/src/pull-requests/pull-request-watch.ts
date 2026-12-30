/**
 * One look at a pull request the factory opened (ADR-066): what GitHub says of it
 * now, where that leaves it, and the revision it needs.
 *
 * GitHub is asked first, and what follows from the answer is recorded in one
 * transaction, alone among looks at the same pull request and only if the database
 * still says what it said before GitHub was asked. A look that was overtaken, by
 * another one or by a revision that finished, records nothing and has to be made
 * again. So of any number of looks at once one queues the revision, and an answer
 * that a revision has made out of date is never acted on.
 */

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import {
  appendEvent,
  conclude,
  decide,
  lastDirection,
  nextRound,
  takesBack,
  type FactoryEvent,
  type PrDecision,
  type PullRequestRecord,
  type PullRequestSnapshot,
  type Revert,
} from '../factory.js';
import type { ReadyRepo } from '../proposals/ready-repos.js';
import { isUnderWay, readKnown, type KnownPullRequest } from './known-pull-request.js';
import type { PullRequestReader, Reading } from './pull-request-reader.js';
import { queueRevision, withdrawRevision } from './revision-job.js';
import type { StuckNotices } from './stuck-notice.js';

/** When to look again although nothing has pointed here: at a time, once a job has finished, or never. */
export interface NextLook {
  at: number | null;
  afterJob: string | null;
}

/** With a hash of the url, the advisory lock that puts looks at one pull request in line (arbitrary, fixed). */
const PULL_REQUEST_LOCK = 0x636f7236;
/** How long GitHub may take to show a commit that was just pushed, and how often to see whether it does. */
const PUSH_APPEARS_MS = 2 * 60_000;
const PUSH_LOOK_MS = 30_000;

const NO_NEED: NextLook = { at: null, afterJob: null };

export class PullRequestWatch {
  readonly #pool: pg.Pool;
  readonly #reader: PullRequestReader;
  readonly #notices: StuckNotices;
  readonly #keyProblem: (orgId: string) => Promise<string | null>;
  readonly #now: () => number;

  constructor(deps: {
    pool: pg.Pool;
    reader: PullRequestReader;
    notices: StuckNotices;
    /** Why an org's jobs have no model key to run on, or null when they have one. */
    keyProblem: (orgId: string) => Promise<string | null>;
    now: () => number;
  }) {
    this.#pool = deps.pool;
    this.#reader = deps.reader;
    this.#notices = deps.notices;
    this.#keyProblem = deps.keyProblem;
    this.#now = deps.now;
  }

  async look(url: string): Promise<NextLook | 'overtaken'> {
    const known = await readKnown(this.#pool, url);
    if (known === null) return NO_NEED;
    // Until then it can push again, and what it spends is not final.
    if (isUnderWay(known.origin)) return { at: null, afterJob: known.origin.id };
    const reading = await this.#reader.read(known.repo, known.record);
    if (reading === null) return NO_NEED;
    if ('lost' in reading) return this.#lose(known, reading.lost);
    return reading.snapshot.state === 'open' ? this.#follow(known, reading) : this.#end(known, reading.snapshot);
  }

  /** Record that a pull request that was merged has been taken back out, where one of `claims` to do so touches what it changed. */
  async reverted(repo: ReadyRepo, { pullRequest: { url, number } }: PullRequestRecord, claims: readonly Revert[]): Promise<void> {
    if (claims.length === 0) return;
    const changed = await this.#reader.pathsChangedBy(repo, number);
    for (const revert of claims) {
      if (!takesBack((await this.#reader.pathsIn(repo, revert.sha)) ?? [], changed ?? [])) continue;
      return this.#alone(url, async (client, known) => {
        if (known !== null) await append(client, conclude(known.record, revert, this.#now()));
      });
    }
  }

  async #follow(known: KnownPullRequest, { snapshot, own }: Reading): Promise<NextLook | 'overtaken'> {
    const { record, repo, origin, jobs, last, leftUsd } = known;
    const now = this.#now();
    if (hasPushedMore(known, snapshot.headSha, now)) return { at: now + PUSH_LOOK_MS, afterJob: null };

    const decision = decide(record, snapshot, { followed: repo.followPullRequests, leftUsd, jobs, now });
    // Asked before the lock is taken, because a key may have to be checked with its provider.
    const keyProblem = decision.revise.length === 0 || origin.orgId === null ? null : await this.#keyProblem(origin.orgId);
    const revision = await this.#record(known, snapshot, decision, keyProblem, now);
    if (revision === 'overtaken') return revision;
    const sayAgainAt = decision.standing === 'stuck' ? await this.#sayStuck(known, snapshot, decision, own) : null;
    return { at: decision.lookAgainAt ?? sayAgainAt, afterJob: revision ?? (last !== null && isUnderWay(last) ? last.id : null) };
  }

  #sayStuck({ record, repo, last }: KnownPullRequest, snapshot: PullRequestSnapshot, { reason, forGitHub = reason }: PrDecision, own: readonly string[]): Promise<number | null> {
    const directedAt = lastDirection(record, snapshot)?.at ?? null;
    return this.#notices.leave(repo, record.pullRequest, { reason: forGitHub, headSha: snapshot.headSha, after: last?.id ?? null, directedAt }, own);
  }

  /** Record where `decision` leaves the pull request, and queue the revision it calls for. Gives the revision's job. */
  #record(known: KnownPullRequest, snapshot: PullRequestSnapshot, decision: PrDecision, keyProblem: string | null, now: number): Promise<string | null | 'overtaken'> {
    const { record, last } = known;
    const { headSha } = snapshot;
    return this.#unlessOvertaken(known, async (client) => {
      const stands = (as: Pick<PrDecision, 'standing' | 'reason'>) => append(client, standingChanged(record, headSha, as, now));
      await append(client, newDirections(record, snapshot));
      if (decision.standing === 'stopped' && last !== null) await withdrawRevision(client, last, 'the factory was told to leave the pull request alone', now);
      if (decision.revise.length === 0) {
        await stands(decision);
        return null;
      }
      const queued = keyProblem !== null ? { refused: keyProblem } : await queueRevision(client, known, snapshot, decision.revise, now);
      if ('refused' in queued) {
        await stands({ standing: 'stuck', reason: queued.refused });
        return null;
      }
      await stands(decision);
      const { url, openedBy } = record.pullRequest;
      const items = decision.revise.map((item) => item.id);
      await append(client, [{ type: 'pr-revision-queued', at: now, goalId: openedBy, url, jobId: queued.jobId, round: nextRound(record), items, headSha }]);
      return queued.jobId;
    });
  }

  #end(known: KnownPullRequest, snapshot: PullRequestSnapshot): Promise<NextLook | 'overtaken'> {
    const now = this.#now();
    return this.#unlessOvertaken(known, async (client) => {
      if (known.last !== null) await withdrawRevision(client, known.last, 'the pull request is no longer open', now);
      await append(client, conclude(known.record, snapshot, now));
      return NO_NEED;
    });
  }

  /** Leave it to a person, in the console only: on GitHub there is nothing that could be read or written, or it is not the factory's. */
  #lose(known: KnownPullRequest, reason: string): Promise<NextLook | 'overtaken'> {
    const now = this.#now();
    return this.#unlessOvertaken(known, async (client) => {
      // How it ended is still so.
      if (known.record.conclusion !== null) return NO_NEED;
      if (known.last !== null) await withdrawRevision(client, known.last, 'the pull request can no longer be followed', now);
      await append(client, standingChanged(known.record, known.record.standing?.headSha ?? '', { standing: 'stuck', reason }, now));
      return NO_NEED;
    });
  }

  /** Run `work` if the database still says what `known` does. */
  #unlessOvertaken<T>(known: KnownPullRequest, work: (client: pg.PoolClient) => Promise<T>): Promise<T | 'overtaken'> {
    return this.#alone(known.record.pullRequest.url, async (client, current) => (current?.version === known.version ? work(client) : 'overtaken'));
  }

  /** Run `work` in a transaction, alone among those about this pull request, with what is known of it now. */
  async #alone<T>(url: string, work: (client: pg.PoolClient, known: KnownPullRequest | null) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    try {
      return await drizzle(client).transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${PULL_REQUEST_LOCK}, hashtext(${url}))`);
        return work(client, await readKnown(client, url));
      });
    } finally {
      client.release();
    }
  }
}

/** Whether the last revision pushed a commit that GitHub's answer is too early to have. */
function hasPushedMore({ record, last }: KnownPullRequest, headSha: string, now: number): boolean {
  const revision = record.revisions.at(-1);
  return revision !== undefined && last !== null && revision.pushes.length > 0 && revision.headSha === headSha && now - last.updatedAt < PUSH_APPEARS_MS;
}

/** What reviewers have told the factory since the last thing it recorded that a person told it. */
function newDirections({ pullRequest: { url, openedBy }, directed }: PullRequestRecord, { directions }: PullRequestSnapshot): FactoryEvent[] {
  const news = directions.filter((d) => directed === null || d.at > directed.at);
  return news.map(({ at, action, by }) => ({ type: 'pr-directed', at, goalId: openedBy, url, action, by }));
}

/** Where the pull request stands, unless the log says so already. */
function standingChanged(record: PullRequestRecord, headSha: string, { standing, reason }: Pick<PrDecision, 'standing' | 'reason'>, now: number): FactoryEvent[] {
  const { pullRequest: { url, openedBy }, standing: was, conclusion } = record;
  // One that was closed stands nowhere until it is seen open again.
  if (conclusion === null && was?.is === standing && was.reason === reason && was.headSha === headSha) return [];
  return [{ type: 'pr-standing-changed', at: now, goalId: openedBy, url, standing, reason, headSha }];
}

/** Each event is filed under the job it is about, so that the job's page and later jobs of the repo have it. */
async function append(client: pg.PoolClient, events: readonly FactoryEvent[]): Promise<void> {
  for (const event of events) await appendEvent(client, event, { jobId: event.goalId, workerId: null });
}
