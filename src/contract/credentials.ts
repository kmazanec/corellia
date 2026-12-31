/**
 * Per-job credentials: what a worker needs to act on one repo and to pay for
 * one job's model calls, resolved when the job is claimed.
 *
 * The rule every implementation keeps (ADR-012): a secret value is read at the
 * boundary that uses it — the git push, the provider request — and appears in
 * no event, transcript, API response, log line, or child-process environment.
 * What may be recorded is where a credential came from, never what it is.
 */

import type { JobRecord } from './jobs.js';

/** A short-lived token good for git and the GitHub API on exactly one repo. */
export interface GitCredential {
  token: string;
  /** Wall-clock ms after which the token no longer works. */
  expiresAt: number;
}

/** Whose model key a job runs on: the org's own, or the factory operator's. */
export type ModelKeySource = 'org' | 'house';

/** Who pays for a job run on the operator's key, and at what rate (ADR-063). */
export interface BilledTerms {
  /** The billing provider's id for the org that pays. */
  customerId: string;
  /** What is added to the measured cost, in hundredths of a percent. */
  markupBps: number;
}

/**
 * The provider keys one job's brain is built from, as the env-shaped map the
 * provider configs already read (e.g. `{ OPENROUTER_API_KEY: … }`).
 */
export interface ModelCredential {
  source: ModelKeySource;
  /** The stored key's id, for the job record; null for the house key. */
  keyId: string | null;
  env: Readonly<Record<string, string>>;
  /** Present only when the org is billed for what this job spends on the house key. */
  billed?: BilledTerms;
}

/** Everything resolved for one claimed job. A null member means "use the process environment". */
export interface JobCredentials {
  git: GitCredential | null;
  model: ModelCredential | null;
}

/** Resolves credentials for jobs. Lives where the secrets do; the engine only sees its results. */
export interface CredentialProvider {
  /** Resolve both credentials for a job about to run. Throws when the job may not run at all. */
  forJob(job: JobRecord): Promise<JobCredentials>;
  /**
   * A fresh repo-scoped git credential, for a job outliving its first token.
   * Null when the repo is no longer granted, so a revoked job stops pushing.
   */
  gitFor(job: JobRecord): Promise<GitCredential | null>;
}
