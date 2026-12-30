/**
 * A worker link that hands each claimed job over with its credentials.
 *
 * It wraps any {@link WorkerLink}, so the queue itself never handles a secret.
 * A claimed job whose credentials cannot be resolved is finished as `blocked`
 * with the reason, and the next job is claimed in its place.
 */

import type { BilledTerms, CredentialProvider, ModelKeySource } from '../contract/credentials.js';
import type { ClaimedJob, JobBrief, JobOutcome, JobRecord, WorkerLink } from '../contract/jobs.js';
import { credentialFailureReason } from './refusal.js';

export interface CredentialedLinkOptions {
  link: WorkerLink;
  provider: CredentialProvider;
  /** Write on the held job whose model key it runs on and, when its org is billed for that, the terms. */
  recordKeySource: (jobId: string, workerId: string, source: ModelKeySource, billed?: BilledTerms) => Promise<void>;
  log?: (line: string) => void;
}

export class CredentialedLink implements WorkerLink {
  readonly #o: CredentialedLinkOptions;
  /**
   * A claimed job that may not run and is not yet recorded so. Kept until the
   * queue has taken it: a job left `running` under this worker would have its
   * lease renewed by every heartbeat and never be seen again.
   */
  #refused: { jobId: string; reason: string } | null = null;

  constructor(opts: CredentialedLinkOptions) {
    this.#o = opts;
  }

  async claim(workerId: string, repos: string[]): Promise<ClaimedJob | null> {
    for (;;) {
      await this.#recordRefusal(workerId);
      const claimed = await this.#o.link.claim(workerId, repos);
      if (claimed === null) return null;
      try {
        return await this.#withCredentials(claimed, workerId);
      } catch (err) {
        this.#refused = { jobId: claimed.job.id, reason: credentialFailureReason(err) };
      }
    }
  }

  async #withCredentials(claimed: ClaimedJob, workerId: string): Promise<ClaimedJob> {
    const credentials = await this.#o.provider.forJob(claimed.job);
    if (credentials.model === null) return { ...claimed, credentials };
    const { source, billed } = credentials.model;
    await this.#o.recordKeySource(claimed.job.id, workerId, source, ...(billed ? [billed] : []));
    return { ...claimed, job: { ...claimed.job, keySource: source }, credentials };
  }

  async #recordRefusal(workerId: string): Promise<void> {
    if (this.#refused === null) return;
    const { jobId, reason } = this.#refused;
    await this.#o.link.finish(jobId, workerId, 'blocked', reason);
    this.#refused = null;
    this.#o.log?.(`${jobId} blocked: ${reason}`);
  }

  register(worker: { id: string; repos: string[]; host: string }): Promise<void> {
    return this.#o.link.register(worker);
  }

  deregister(workerId: string): Promise<void> {
    return this.#o.link.deregister(workerId);
  }

  heartbeat(workerId: string): Promise<void> {
    return this.#o.link.heartbeat(workerId);
  }

  park(jobId: string, workerId: string, brief: JobBrief): Promise<void> {
    return this.#o.link.park(jobId, workerId, brief);
  }

  finish(jobId: string, workerId: string, outcome: JobOutcome, detail?: string): Promise<void> {
    return this.#o.link.finish(jobId, workerId, outcome, detail);
  }

  sweepExpiredParks(now: number): Promise<JobRecord[]> {
    return this.#o.link.sweepExpiredParks(now);
  }
}
