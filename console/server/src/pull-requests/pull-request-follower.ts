/**
 * When to look at which of the factory's pull requests (ADR-066): when GitHub says
 * something happened to one, when an earlier look said to look again, and every so
 * often at all that are open.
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
import { readyRepo, type ReadyRepo } from '../proposals/ready-repos.js';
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

/** How long after a look failed to make it again. */
const RETRY_MS = 60_000;
/** Whether a commit may be a revert, which `revertsIn` says for certain. */
const MAY_REVERT = /\brevert/i;

export class PullRequestFollower {
  readonly #pool: pg.Pool;
  readonly #watch: PullRequestWatch;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  /** By url, every open pull request that has been looked at. A process that starts has none, and looks at them all. */
  readonly #next = new Map<string, NextLook>();
  /** The looks being made, and whether something happened since each began. */
  readonly #looking = new Map<string, { again: boolean; done: Promise<void> }>();

  constructor(deps: { pool: pg.Pool; watch: PullRequestWatch; now: () => number; log?: (line: string) => void }) {
    this.#pool = deps.pool;
    this.#watch = deps.watch;
    this.#now = deps.now;
    this.#log = deps.log ?? ((line) => console.log(line));
  }

  /** Look where one authenticated delivery points, without keeping GitHub waiting for the look. */
  async handle(event: string, delivery: PullRequestDelivery): Promise<void> {
    const slug = delivery.repository?.full_name;
    const pointsAt = whatItIsAbout(event, delivery);
    if (pointsAt === null || typeof slug !== 'string') return;
    const repo = await readyRepo(drizzle(this.#pool), slug);
    if (repo === null) return;
    const about = (await readPullRequests(this.#pool, { repo })).filter((r) => mayChange(r) && pointsAt(r));
    for (const { pullRequest } of about) void this.#look(pullRequest.url);
  }

  /** Look at one soon, because a person told the factory something about it, without keeping them waiting for the look. */
  lookAt(url: string): void {
    void this.#look(url);
  }

  /** Look at every open pull request, for hosts GitHub cannot reach and deliveries that were lost. */
  async poll(): Promise<void> {
    for (const url of await this.#open()) await this.#look(url);
  }

  /** Look at those whose time has come, whose job has finished, or that no look has been made at yet. */
  async lookAtDue(): Promise<void> {
    const open = await this.#open();
    for (const url of this.#next.keys()) if (!open.includes(url)) this.#next.delete(url);
    const finished = await this.#finished([...this.#next.values()].flatMap(({ afterJob }) => afterJob ?? []));
    for (const url of open) {
      const next = this.#next.get(url);
      if (next === undefined || (next.at !== null && next.at <= this.#now()) || (next.afterJob !== null && finished.has(next.afterJob))) await this.#look(url);
    }
  }

  /** Record which of the factory's merged pull requests `commits`, new on the repo's default branch, take back out. */
  async landed(repo: ReadyRepo, commits: readonly LandedCommit[]): Promise<void> {
    if (!commits.some((c) => MAY_REVERT.test(c.message))) return;
    // One merged and reverted since the last look is known to be merged only after this one.
    for (const url of await this.#open(repo)) await this.#look(url);
    const now = this.#now();
    const merged = await readPullRequests(this.#pool, { repo, mergedSince: now - REVERT_WINDOW_MS });
    for (const { record, revert } of revertsIn(commits, merged, now)) await this.#watch.reverted(record.pullRequest.url, revert);
  }

  /** Resolves when no look is being made. */
  async idle(): Promise<void> {
    while (this.#looking.size > 0) await Promise.all([...this.#looking.values()].map((l) => l.done));
  }

  /** Look now, or once more after the look that is being made: what happened since it began, it may have missed. */
  #look(url: string): Promise<void> {
    const underWay = this.#looking.get(url);
    if (underWay !== undefined) {
      underWay.again = true;
      return underWay.done;
    }
    const looking = { again: true, done: Promise.resolve() };
    this.#looking.set(url, looking);
    looking.done = this.#lookUntilCurrent(url, looking);
    return looking.done;
  }

  async #lookUntilCurrent(url: string, looking: { again: boolean }): Promise<void> {
    while (looking.again) {
      looking.again = false;
      this.#next.set(url, await this.#lookOnce(url));
    }
    this.#looking.delete(url);
  }

  async #lookOnce(url: string): Promise<NextLook> {
    try {
      return await this.#watch.look(url);
    } catch (err) {
      this.#log(`[console] looking at ${url} failed: ${err instanceof Error ? err.message : 'unknown error'}`);
      return { at: this.#now() + RETRY_MS, afterJob: null };
    }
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
