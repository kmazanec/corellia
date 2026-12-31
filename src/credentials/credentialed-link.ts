/**
 * A worker link that hands each claimed job over with its credentials.
 *
 * It wraps any {@link WorkerLink}, so the queue itself never handles a secret.
 * A claimed job whose credentials are refused is finished as `blocked` with the
 * reason; one whose credentials are out of reach, because GitHub or the
 * database is down, goes back to the queue to be tried later (ADR-064). Either
 * way the next job is claimed in its place.
 */

import type { BilledTerms, CredentialProvider, ModelKeySource } from '../contract/credentials.js';
import type { ClaimedJob, JobBrief, JobOutcome, JobRecord, WorkerLink } from '../contract/jobs.js';
import { isOutage } from './outage.js';
import { credentialFailureReason, credentialFault } from './refusal.js';

/** Writes on a held job whose model key it runs on, the id of the org's, and, when the org is billed for it, the terms. */
export type RecordKeySource = (
  jobId: string,
  workerId: string,
  source: ModelKeySource,
  keyId: string | null,
  billed?: BilledTerms,
) => Promise<void>;

export interface CredentialedLinkOptions {
  link: WorkerLink;
  provider: CredentialProvider;
  recordKeySource: RecordKeySource;
  log?: (line: string) => void;
}

export class CredentialedLink implements WorkerLink {
  readonly #o: CredentialedLinkOptions;
  /**
   * A claimed job that will not run now and is not yet recorded so. Kept until
   * the queue has taken it: a job left `running` under this worker would have its
   * lease renewed by every heartbeat and never be seen again.
   */
  #turnedDown: { jobId: string; reason: string; retry: boolean } | null = null;

  constructor(opts: CredentialedLinkOptions) {
    this.#o = opts;
  }

  async claim(workerId: string, repos: string[]): Promise<ClaimedJob | null> {
    for (;;) {
      await this.#recordTurnedDown(workerId);
      const claimed = await this.#o.link.claim(workerId, repos);
      if (claimed === null) return null;
      try {
        return await this.#withCredentials(claimed, workerId);
      } catch (err) {
        const retry = isOutage(err);
        this.#turnedDown = { jobId: claimed.job.id, reason: retry ? credentialFault(err) : credentialFailureReason(err), retry };
      }
    }
  }

  async #withCredentials(claimed: ClaimedJob, workerId: string): Promise<ClaimedJob> {
    const credentials = await this.#o.provider.forJob(claimed.job);
    if (credentials.model === null) return { ...claimed, credentials };
    const { source, keyId, billed } = credentials.model;
    await this.#o.recordKeySource(claimed.job.id, workerId, source, keyId, ...(billed ? [billed] : []));
    return { ...claimed, job: { ...claimed.job, keySource: source, keyId }, credentials };
  }

  async #recordTurnedDown(workerId: string): Promise<void> {
    if (this.#turnedDown === null) return;
    const { jobId, reason, retry } = this.#turnedDown;
    const outcome = retry ? await this.#o.link.defer(jobId, workerId, reason) : 'blocked';
    if (!retry) await this.#o.link.finish(jobId, workerId, 'blocked', reason);
    this.#turnedDown = null;
    this.#o.log?.(`${jobId} ${outcome}: ${reason}`);
  }

  register(worker: { id: string; repos: string[]; host: string }): Promise<void> {
    return this.#o.link.register(worker);
  }

  deregister(workerId: string): Promise<void> {
    return this.#o.link.deregister(workerId);
  }

  heartbeat(workerId: string): Promise<boolean> {
    return this.#o.link.heartbeat(workerId);
  }

  park(jobId: string, workerId: string, brief: JobBrief): Promise<void> {
    return this.#o.link.park(jobId, workerId, brief);
  }

  finish(jobId: string, workerId: string, outcome: JobOutcome, detail?: string): Promise<void> {
    return this.#o.link.finish(jobId, workerId, outcome, detail);
  }

  defer(jobId: string, workerId: string, reason: string): Promise<'deferred' | 'blocked'> {
    return this.#o.link.defer(jobId, workerId, reason);
  }

  letGo(jobId: string, workerId: string): Promise<void> {
    return this.#o.link.letGo(jobId, workerId);
  }

  sweepExpiredParks(now: number): Promise<JobRecord[]> {
    return this.#o.link.sweepExpiredParks(now);
  }
}
