/**
 * Creating the deployment's GitHub App through GitHub's manifest flow: the
 * browser posts a manifest to GitHub, the person confirms, and GitHub returns a
 * one-time code that is exchanged here for the App's keys.
 */

import { GitHubApiError, GITHUB_API } from '../factory.js';
import type { NewGitHubApp } from './app-registry.js';
import { isAccountLogin } from './repo-slug.js';

/** The console paths registered with GitHub. */
export const CONSOLE_PATHS = {
  manifestCallback: '/api/setup/github-app/callback',
  signInCallback: '/api/auth/callback',
  installed: '/api/github/setup',
  webhook: '/api/github/webhook',
} as const;

/**
 * The App's permissions: what a job needs on a repo, reading the issues people label
 * for the factory and what CI says of its pull requests, and reading org membership.
 * Nothing writes at the org level.
 */
const PERMISSIONS = {
  contents: 'write',
  pull_requests: 'write',
  metadata: 'read',
  checks: 'read',
  actions: 'read',
  statuses: 'read',
  issues: 'read',
  members: 'read',
} as const;

const APP_NAME_MAX = 34;

export function appManifest(origin: string): Record<string, unknown> {
  const url = new URL(origin);
  return {
    name: `corellia-${url.hostname.replace(/[^a-z0-9]+/gi, '-')}`.slice(0, APP_NAME_MAX).replace(/-+$/, ''),
    url: origin,
    description: 'Lets the Corellia factory at this address work on the repositories you choose.',
    // GitHub cannot reach a console that is only on this machine; the hook stays registered but off.
    hook_attributes: { url: `${origin}${CONSOLE_PATHS.webhook}`, active: url.protocol === 'https:' },
    redirect_url: `${origin}${CONSOLE_PATHS.manifestCallback}`,
    callback_urls: [`${origin}${CONSOLE_PATHS.signInCallback}`],
    setup_url: `${origin}${CONSOLE_PATHS.installed}`,
    setup_on_update: true,
    public: true,
    // Installation and authorization events reach every App without a subscription.
    default_events: [
      'organization',
      'repository',
      'push',
      'check_suite',
      'status',
      'issues',
      'issue_comment',
      'pull_request',
      'pull_request_review',
      'pull_request_review_comment',
    ],
    default_permissions: PERMISSIONS,
  };
}

/** Where the browser posts the manifest: the person's own settings, or an organization's. */
export function manifestFormAction(state: string, organization?: string): string {
  if (organization !== undefined && !isAccountLogin(organization)) throw new Error('not a GitHub organization name');
  const base = organization === undefined ? 'https://github.com/settings/apps/new' : `https://github.com/organizations/${organization}/settings/apps/new`;
  return `${base}?state=${encodeURIComponent(state)}`;
}

/** Exchange the one-time code for the new App. The code itself is the credential, so no token is sent. */
export async function convertManifestCode(code: string, fetchImpl: typeof fetch): Promise<NewGitHubApp> {
  const response = await fetchImpl(`${GITHUB_API}/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: 'POST',
    headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'corellia' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new GitHubApiError(response.status, 'create App from manifest', 'the code was refused');
  const created = (await response.json()) as {
    id: number;
    slug: string;
    name: string;
    owner: { id?: number; login?: string; slug?: string } | null;
    client_id: string;
    client_secret: string;
    webhook_secret: string | null;
    pem: string;
  };
  return {
    appId: String(created.id),
    slug: created.slug,
    name: created.name,
    ownerLogin: created.owner?.login ?? created.owner?.slug ?? '',
    ownerId: created.owner?.id === undefined ? null : String(created.owner.id),
    clientId: created.client_id,
    clientSecret: created.client_secret,
    webhookSecret: created.webhook_secret || null,
    privateKey: created.pem,
  };
}
