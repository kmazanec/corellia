/**
 * Telling an outage from a refusal: which failures pass on their own, so the
 * work can wait for them, and which need a person.
 */

import { GitHubApiError, isRateLimited } from './github-app.js';

/** Node and undici codes for a peer that could not be reached or hung up. */
const NETWORK_CODES = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);

/** SQLSTATE classes for a Postgres that is down, starting, stopping, full, or gave up a transaction under load. */
const DATABASE_OUTAGE = /^(08|40|53|57P|58)[0-9A-Z]*$/;

/** What node-postgres says, without a code, when a connection is lost or none comes free in time. */
const LOST_CONNECTION = /^(Connection terminated|timeout exceeded when trying to connect)/;

/** Whether `err` says GitHub, the network, or the database was out of reach, rather than that it said no. */
export function isOutage(err: unknown): boolean {
  if (err instanceof GitHubApiError) return err.status >= 500 || isRateLimited(err);
  if (!(err instanceof Error)) return false;
  if (err.name === 'TimeoutError' || LOST_CONNECTION.test(err.message)) return true;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && (NETWORK_CODES.has(code) || DATABASE_OUTAGE.test(code))) return true;
  if (err instanceof AggregateError && err.errors.some(isOutage)) return true;
  return err.cause !== undefined && isOutage(err.cause);
}
