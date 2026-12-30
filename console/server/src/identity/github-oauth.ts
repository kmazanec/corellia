/**
 * GitHub's user authorization flow for the App: the authorize redirect, the code
 * exchange, and token refresh. State ties the callback to the browser that began
 * the flow; PKCE ties the code to the verifier only this console holds.
 */

import { createHash, randomBytes } from 'node:crypto';

import type { GitHubApp } from './app-registry.js';

const AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';

export interface UserTokens {
  accessToken: string;
  /** Null when the App issues tokens that do not expire. */
  refreshToken: string | null;
  accessExpiresAt: number | null;
}

/** GitHub answered and said no: the code or refresh token is spent, expired, or revoked. */
export class OAuthRefused extends Error {
  constructor(reason: string) {
    super(`GitHub refused the authorization (${reason})`);
    this.name = 'OAuthRefused';
  }
}

export const randomToken = (): string => randomBytes(32).toString('base64url');

export function authorizeUrl(app: GitHubApp, flow: { state: string; verifier: string; redirectUri: string }): string {
  const query = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: flow.redirectUri,
    state: flow.state,
    code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
    code_challenge_method: 'S256',
    // Asks for an expiring token with a refresh token, whatever the App's own default is.
    scope: 'offline_access',
  });
  return `${AUTHORIZE_URL}?${query}`;
}

export interface OAuthDeps {
  fetchImpl: typeof fetch;
  now: () => number;
}

export function exchangeCode(app: GitHubApp, flow: { code: string; verifier: string; redirectUri: string }, deps: OAuthDeps): Promise<UserTokens> {
  return requestTokens(app, { code: flow.code, code_verifier: flow.verifier, redirect_uri: flow.redirectUri }, deps);
}

/** Spend a refresh token for a new pair. GitHub invalidates the old pair at once. */
export function refreshTokens(app: GitHubApp, refreshToken: string, deps: OAuthDeps): Promise<UserTokens> {
  return requestTokens(app, { grant_type: 'refresh_token', refresh_token: refreshToken }, deps);
}

/** Throws {@link OAuthRefused} on a refusal and a plain error when GitHub could not be reached. */
async function requestTokens(app: GitHubApp, params: Record<string, string>, deps: OAuthDeps): Promise<UserTokens> {
  const response = await deps.fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'corellia' },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...params }).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`GitHub token request failed (${response.status})`);
  const body = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!body.access_token) throw new OAuthRefused(/^[a-z_]{1,60}$/.test(body.error ?? '') ? body.error! : 'no token');
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    accessExpiresAt: body.expires_in === undefined ? null : deps.now() + body.expires_in * 1000,
  };
}
