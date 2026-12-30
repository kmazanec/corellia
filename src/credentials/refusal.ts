/**
 * Saying why a job's credentials stopped it, without saying anything secret.
 */

import { GitHubApiError } from './github-app.js';

/**
 * A job may not run, or may not go on, because of its credentials. The message
 * is written for an operator: it names what is missing and who can fix it, and
 * is safe to store and show.
 */
export class CredentialRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialRefusal';
  }
}

/**
 * The reason to record for any error met while handling credentials. Only a
 * message written here or by the GitHub client is repeated; anything else is
 * named by its code, since a foreign error's text may quote what it was given.
 */
export function credentialFailureReason(err: unknown): string {
  if (err instanceof CredentialRefusal) return err.message;
  const prefix = "the job's credentials could not be resolved";
  if (err instanceof GitHubApiError) return `${prefix}: ${err.message}`;
  return `${prefix} (${errorCode(err)}); commission it again once the cause is fixed`;
}

function errorCode(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown error';
  const cause = err.cause instanceof Error ? err.cause : err;
  const code = (cause as { code?: unknown }).code;
  return typeof code === 'string' ? code : err.name;
}
