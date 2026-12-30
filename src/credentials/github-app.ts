/**
 * Acting as a GitHub App: signing the App's JWT and minting installation
 * tokens scoped to one repository.
 *
 * The App's private key never leaves this module's caller; what jobs receive is
 * the short-lived token (about an hour), good for one repo.
 */

import { createSign } from 'node:crypto';

import type { GitCredential } from '../contract/credentials.js';

export const GITHUB_API = 'https://api.github.com';

/** What a job may do with its repo. Nothing at the org level, no workflow or admin rights. */
export const JOB_TOKEN_PERMISSIONS = {
  contents: 'write',
  pull_requests: 'write',
  metadata: 'read',
  checks: 'read',
} as const;

/** GitHub App permission names and levels, as an installation token is asked for. */
export type RepoTokenPermissions = Readonly<Record<string, 'read' | 'write'>>;

export interface GitHubAppKey {
  appId: string;
  /** PEM private key. */
  privateKey: string;
}

/** A GitHub API call that answered with an error status. Carries no credential. */
export class GitHubApiError extends Error {
  readonly status: number;
  /** When GitHub said it can be asked again; empty when it did not say. */
  readonly wait: RateWait;
  constructor(status: number, operation: string, message: string, wait: RateWait = {}) {
    super(`GitHub ${operation} failed (${status}): ${message}`);
    this.name = 'GitHubApiError';
    this.status = status;
    this.wait = wait;
  }
}

/** How GitHub says for how long it turns calls down: from now on, or until a moment on the clock. */
export interface RateWait {
  forMs?: number;
  untilMs?: number;
}

/** Whether GitHub turned the call down for its rate, which passes on its own. */
export function isRateLimited(err: GitHubApiError): boolean {
  const { status, wait, message } = err;
  return status === 429 || (status === 403 && (wait.forMs !== undefined || wait.untilMs !== undefined || /rate limit/i.test(message)));
}

/** The App's own JWT, valid ten minutes; backdated a minute for clock drift. */
export function signAppJwt(key: GitHubAppKey, nowMs: number = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: key.appId })}`;
  const signature = createSign('RSA-SHA256').update(body).sign(key.privateKey).toString('base64url');
  return `${body}.${signature}`;
}

export interface GitHubRequest {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  /** Sent as `Authorization: Bearer <token>`: an App JWT, installation token, or user token. */
  token: string;
  body?: unknown;
  /** Names the call in error messages, e.g. `mint installation token`. */
  operation: string;
}

/** One GitHub REST call. Throws {@link GitHubApiError} on any non-2xx answer. */
export async function githubRequest<T>(request: GitHubRequest, fetchImpl: typeof fetch = fetch): Promise<T> {
  const response = await fetchImpl(`${GITHUB_API}${request.path}`, {
    method: request.method ?? 'GET',
    headers: {
      authorization: `Bearer ${request.token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'corellia',
      ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new GitHubApiError(response.status, request.operation, errorMessage(text), rateWait(response.headers));
  }
  return (text === '' ? undefined : JSON.parse(text)) as T;
}

/** The reset is on every answer, and means something only once nothing is left. */
function rateWait(headers: Headers): RateWait {
  const seconds = (name: string): number => Number.parseInt(headers.get(name) ?? '', 10);
  const [after, reset] = [seconds('retry-after'), seconds('x-ratelimit-reset')];
  if (after >= 0) return { forMs: after * 1000 };
  return headers.get('x-ratelimit-remaining') === '0' && reset >= 0 ? { untilMs: reset * 1000 } : {};
}

function errorMessage(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === 'object' && parsed !== null && 'message' in parsed) return String(parsed.message);
  } catch {
    // Not JSON: a proxy or outage page, whose body says nothing useful here.
  }
  return 'no message';
}

/** A repo to mint a token for. */
export interface TokenRepo {
  /** `owner/name`. */
  repo: string;
  /** GitHub's id for it, which decides when it is known: the name may be another repo's by now. */
  repoId: string | null;
}

/**
 * Mint an installation token that works on one repo and nothing else, with a
 * job's permissions unless told otherwise. GitHub refuses to mint
 * one with a permission the installation has not been granted.
 */
export async function mintRepoToken(
  key: GitHubAppKey,
  installationId: number,
  { repo, repoId }: TokenRepo,
  opts: { fetchImpl?: typeof fetch; now?: () => number; permissions?: RepoTokenPermissions } = {},
): Promise<GitCredential> {
  const name = repo.split('/')[1];
  if (name === undefined || name === '') throw new Error(`"${repo}" is not an owner/name repo slug`);
  const minted = await githubRequest<{ token: string; expires_at: string }>(
    {
      method: 'POST',
      path: `/app/installations/${installationId}/access_tokens`,
      token: signAppJwt(key, opts.now?.()),
      body: { ...(repoId === null ? { repositories: [name] } : { repository_ids: [Number(repoId)] }), permissions: opts.permissions ?? JOB_TOKEN_PERMISSIONS },
      operation: `mint token for ${repo}`,
    },
    opts.fetchImpl,
  );
  return { token: minted.token, expiresAt: Date.parse(minted.expires_at) };
}
