/**
 * When to look at which of the factory's pull requests (ADR-066): when GitHub says
 * something happened to one, when an earlier look said to look again, and every so
 * often at all that are open or were closed lately.
 *
 * A delivery is trusted only to say where to look, so a forged, late, or repeated
 * one can at most cause a look that finds nothing new. One that fails costs nobody
 * else theirs, and is made again.
 */

import { and, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaJobs } from '../db/schema.js';
import { readPullRequests, REVERT_WINDOW_MS, revertsIn, TERMINAL_JOB_STATES, type LandedCommit, type PullRequestRecord } from '../factory.js';
import { RateLimited } from '../identity/rate-limits.js';
import { readyRepo, type ReadyRepo } from '../proposals/ready-repos.js';
import { BackOff } from './back-off.js';
import { LookLine } from './look-line.js';
import type { NextLook, PullRequestWatch } from './pull-request-watch.js';

/** The parts of a delivery that say where to look. Anything may be missing or of another type. */
export interface PullRequestDelivery {
  action?: unknown;
  repository?: { full_name?: unknown } | null;
  pull_request?: { number?: unknown } | null;
  issue?: { number?: unknown; pull_request?: unknown } | null;
  check_suite?: { head_branch?: unknown } | null;
  branches?: unknown;
}

/** How long after a pull request was closed to see whether it has been opened again. */
const REOPENED_WITHIN_MS = 14 * 24 * 60 * 60_000;
/** Whether a commit may be a revert, which `revertsIn` says for certain. */
const MAY_REVERT = /\brevert/i;

export class PullRequestFollower {
  readonly #pool: pg.Pool;
  readonly #watch: PullRequestWatch;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  /** By url, every open pull request that has been looked at. A process that starts has none, and looks at them all. */
  readonly #next = new Map<string, NextLook>();
  readonly #line: LookLine;
  readonly #failures: BackOff;

  constructor(deps: { pool: pg.Pool; watch: PullRequestWatch; now: () => number; wait?: ((ms: number) => Promise<void>) | undefined; log: (line: string) => void }) {
    const { now, wait } = deps;
    this.#pool = deps.pool;
    this.#watch = deps.watch;
    this.#now = now;
    this.#log = deps.log;
    this.#line = new LookLine({ look: (url) => this.#look(url), now, wait });
    this.#failures = new BackOff(now);
  }

  /** Look where one authenticated delivery points, without keeping GitHub waiting for the look. */
  async handle(event: string, delivery: PullRequestDelivery): Promise<void> {
    const slug = delivery.repository?.full_name;
    const pointsAt = whatItIsAbout(event, delivery);
    if (pointsAt === null || typeof slug !== 'string') return;
    const repo = await readyRepo(drizzle(this.#pool), slug);
    if (repo === null) return;
    const about = (await readPullRequests(this.#pool, { repo })).filter((r) => mayChange(r) && pointsAt(r));
    for (const { pullRequest } of about) this.lookAt(pullRequest.url);
  }

  /** Look at one soon, without keeping whoever asks waiting for the look. */
  lookAt(url: string): void {
    void this.#line.join(url);
  }

  /** Have every pull request that may have changed looked at, for hosts GitHub cannot reach and deliveries that were lost. */
  async poll(): Promise<void> {
    for (const url of await this.#mayHaveChanged()) if (this.#failures.until(url) === null) this.#lookOnceMore(url);
  }

  /** Have those looked at whose time has come, whose job has finished, or that no look has been made at yet. */
  async lookAtDue(): Promise<void> {
    const open = await this.#open();
    for (const url of this.#next.keys()) if (!open.includes(url)) this.#next.delete(url);
    const finished = await this.#finished([...this.#next.values()].flatMap(({ afterJob }) => afterJob ?? []));
    for (const url of open) {
      const next = this.#next.get(url);
      if (next === undefined || (next.at !== null && next.at <= this.#now()) || (next.afterJob !== null && finished.has(next.afterJob))) this.#lookOnceMore(url);
    }
  }

  /** Record which of the factory's merged pull requests `commits`, new on the repo's default branch, take back out. */
  async landed(repo: ReadyRepo, commits: readonly LandedCommit[]): Promise<void> {
    if (!commits.some((c) => MAY_REVERT.test(c.message))) return;
    // One merged and reverted since the last look is known to be merged only after this one.
    await Promise.all((await this.#mayHaveChanged(repo)).map((url) => this.#line.join(url)));
    const now = this.#now();
    for (const record of await readPullRequests(this.#pool, { repo, ended: { as: 'merged', since: now - REVERT_WINDOW_MS } })) {
      const claims = revertsIn(commits, [record], repo.repo, now).map(({ revert }) => revert);
      await this.#watch.reverted(repo, record, claims);
    }
  }

  /** Resolves when no look is being made or waiting to be. */
  idle(): Promise<void> {
    return this.#line.idle();
  }

  /** Begin no more looks. Resolves when those being made have ended. */
  stop(): Promise<void> {
    return this.#line.stop();
  }

  /** Nothing is known to have happened, so one that is in line, or being looked at, is not looked at again for this. */
  #lookOnceMore(url: string): void {
    if (!this.#line.has(url)) this.lookAt(url);
  }

  async #look(url: string): Promise<void> {
    try {
      const next = await this.#watch.look(url);
      this.#failures.succeeded(url);
      if (next === 'overtaken') this.lookAt(url);
      else this.#next.set(url, next);
    } catch (err) {
      this.#log(`[console] looking at ${url} failed: ${err instanceof Error ? err.message : 'unknown error'}`);
      this.#next.set(url, { at: this.#failures.failed(url, err instanceof RateLimited ? err.until : 0), afterJob: null });
    }
  }

  /** Those that are open, and those that somebody closed without merging and may have opened again. */
  async #mayHaveChanged(repo?: ReadyRepo): Promise<string[]> {
    const closed = await readPullRequests(this.#pool, { ended: { as: 'closed', since: this.#now() - REOPENED_WITHIN_MS }, ...(repo === undefined ? {} : { repo }) });
    return [...(await this.#open(repo)), ...closed.map((r) => r.pullRequest.url)];
  }

  async #open(repo?: ReadyRepo): Promise<string[]> {
    return (await readPullRequests(this.#pool, { concluded: false, ...(repo === undefined ? {} : { repo }) })).map((r) => r.pullRequest.url);
  }

  async #finished(jobs: string[]): Promise<Set<string>> {
    if (jobs.length === 0) return new Set();
    const { id, state } = corelliaJobs;
    const rows = await drizzle(this.#pool).select({ id }).from(corelliaJobs).where(and(inArray(id, jobs), inArray(state, [...TERMINAL_JOB_STATES])));
    return new Set(rows.map((r) => r.id));
  }
}

/** Whether a look could find anything new: one that was closed may have been reopened, and one that was merged stays so. */
const mayChange = ({ conclusion }: PullRequestRecord): boolean => conclusion === null || conclusion.is === 'closed';

/** Which pull requests of its repo a delivery is about, or null when it is of no interest. */
function whatItIsAbout(event: string, delivery: PullRequestDelivery): ((record: PullRequestRecord) => boolean) | null {
  const numbered = (number: unknown) => (r: PullRequestRecord) => r.pullRequest.number === number;
  const from = (branches: unknown[]) => (r: PullRequestRecord) => r.conclusion === null && branches.includes(r.pullRequest.branch);
  switch (event) {
    case 'pull_request':
    case 'pull_request_review':
    case 'pull_request_review_comment':
      return numbered(delivery.pull_request?.number);
    case 'issue_comment':
      return delivery.issue?.pull_request ? numbered(delivery.issue.number) : null;
    case 'check_suite':
      return delivery.action === 'completed' ? from([delivery.check_suite?.head_branch]) : null;
    case 'status':
      return Array.isArray(delivery.branches) ? from(delivery.branches.map((b: { name?: unknown } | null) => b?.name)) : null;
    default:
      return null;
  }
}
