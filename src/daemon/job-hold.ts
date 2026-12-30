/**
 * Whether a worker still has the job it is running (ADR-051).
 *
 * The queue gives a job to another worker once this one's lease has run out,
 * and only the queue knows that it did. Heartbeats bring the news. When none has
 * got through for as long as a lease lasts, nothing here can be trusted any
 * more, so the next thing the run wants to start waits for the queue to answer.
 */

import { JOB_LEASE_MS } from '../contract/jobs.js';
import type { GitTokenSource } from '../engine/git-token.js';
import type { RunHold } from '../engine/run-hold.js';

/** Why a run was stopped: its job is no longer this worker's, or may not be. */
export class JobLost extends Error {
  override readonly name = 'JobLost';
}

export interface JobHoldOptions {
  jobId: string;
  /** Asks the queue whether the worker holds the job, which also renews the lease. */
  ask: () => Promise<boolean>;
  now: () => number;
  log: (line: string) => void;
}

export class JobHold implements RunHold {
  readonly #o: JobHoldOptions;
  readonly #over = new AbortController();
  /** When the last question the queue answered with yes was asked. */
  #heldAt: number;

  constructor(opts: JobHoldOptions) {
    this.#o = opts;
    this.#heldAt = opts.now();
  }

  /** Why the run was stopped, or null while the job is still this worker's as far as anyone has said. */
  get lost(): JobLost | null {
    return this.#over.signal.aborted ? (this.#over.signal.reason as JobLost) : null;
  }

  get signal(): AbortSignal {
    return this.#over.signal;
  }

  /** One heartbeat. A queue that does not answer costs nothing until the lease has run out. */
  async beat(): Promise<void> {
    await this.#ask();
  }

  async refusal(): Promise<string | null> {
    if (this.lost === null && !this.#hasLapsed()) return null;
    return this.confirm();
  }

  /**
   * Ask the queue now, for an act that must not happen twice, such as a push.
   * Returns why it may not go ahead: the job is lost, or the queue cannot say.
   */
  async confirm(): Promise<string | null> {
    if (this.lost === null && (await this.#ask())) return null;
    if (this.#hasLapsed()) this.#lose(`the job queue has not answered for ${JOB_LEASE_MS / 1_000} s, so another worker may have ${this.#o.jobId} by now`);
    return this.lost?.message ?? `the job queue could not be asked whether ${this.#o.jobId} is still this worker's`;
  }

  /** Whether the queue says yes. No is the end of the run; no answer decides nothing. */
  async #ask(): Promise<boolean> {
    const askedAt = this.#o.now();
    let isHeld: boolean;
    try {
      isHeld = await this.#o.ask();
    } catch (err) {
      this.#o.log(`heartbeat failed: ${String(err)}`);
      return false;
    }
    if (isHeld) this.#heldAt = Math.max(this.#heldAt, askedAt);
    else this.#lose(`this worker lost ${this.#o.jobId}: it was silent for longer than its lease, and the queue took the job back`);
    return isHeld;
  }

  #hasLapsed(): boolean {
    return this.#o.now() - this.#heldAt >= JOB_LEASE_MS;
  }

  #lose(reason: string): void {
    if (this.lost === null) this.#over.abort(new JobLost(reason));
  }
}

/**
 * Model calls that stop being sent once the run may not go on. The answer is an
 * error no caller retries, so the tree winds down as it does on a refused key.
 */
export function heldFetch(hold: RunHold, fetchImpl: typeof fetch): typeof fetch {
  return async (input, init) => {
    const refusal = await hold.refusal();
    if (refusal === null) return fetchImpl(input, init);
    return new Response(JSON.stringify({ error: { message: refusal } }), { status: 409 });
  };
}

/** A token given out only once the queue has just said the job is still this worker's: without one nothing is pushed and no PR opened. */
export function heldGitToken(hold: JobHold, source: GitTokenSource): GitTokenSource {
  return {
    repo: source.repo,
    async token() {
      const answer = await source.token();
      const refusal = answer.ok ? await hold.confirm() : null;
      return refusal === null ? answer : { ok: false, reason: refusal };
    },
  };
}
