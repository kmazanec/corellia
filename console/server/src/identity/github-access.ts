/**
 * What GitHub says one user may reach through the App, read with that user's own
 * token: the installations they belong to, their role in each, and their
 * permission on each repo the installation covers.
 *
 * GitHub answers these from both sides at once, so a repo appears only if the
 * installation covers it and the user has been given access to it. A public repo
 * the user can merely browse does not appear.
 */

import type { AccountType, OrgRole, RepoPermission } from '../db/schema.js';
import { GitHubApiError, githubRequest, isRateLimited } from '../factory.js';
import { parseRepoSlug, repoKey } from './repo-slug.js';

const PAGE = 100;
const PAGES_AT_ONCE = 5;
/** What a list has past this many pages is not read: repos there are treated as not reachable. */
const MAX_PAGES = 100;

/** An installation as GitHub describes it, for a user or for the App. */
export interface GitHubInstallation {
  id: number;
  account: { id: number; login: string; type: string } | null;
  suspended_at: string | null;
}

/** An installation on an account that can own repos. */
export interface Installation {
  installationId: number;
  orgId: string;
  login: string;
  accountType: AccountType;
  suspended: boolean;
}

export interface GitHubAccess {
  orgs: (Installation & { role: OrgRole })[];
  repos: { repo: string; repoId: string; orgId: string; permission: RepoPermission }[];
}

export interface GitHubUser {
  id: string;
  login: string;
}

/** The installation in the console's terms; null for account types that own no repos. */
export function parseInstallation(raw: GitHubInstallation): Installation | null {
  const account = raw.account;
  if (account === null || (account.type !== 'Organization' && account.type !== 'User')) return null;
  return {
    installationId: raw.id,
    orgId: String(account.id),
    login: account.login,
    accountType: account.type,
    suspended: raw.suspended_at !== null && raw.suspended_at !== undefined,
  };
}

export async function readUser(token: string, fetchImpl: typeof fetch): Promise<GitHubUser> {
  const user = await githubRequest<{ id: number; login: string }>({ path: '/user', token, operation: 'read the signed-in user' }, fetchImpl);
  return { id: String(user.id), login: user.login };
}

export async function readAccess(user: GitHubUser, token: string, fetchImpl: typeof fetch): Promise<GitHubAccess> {
  const raw = await readPages<GitHubInstallation>('/user/installations', 'installations', token, fetchImpl);
  const installations = raw.map(parseInstallation).filter((i) => i !== null);
  const perOrg = await Promise.all(
    installations.map(async (installation) => {
      const [role, repos] = await Promise.all([
        readRole(installation, user, token, fetchImpl),
        installation.suspended ? [] : readRepos(installation, token, fetchImpl),
      ]);
      return { org: { ...installation, role }, repos };
    }),
  );
  return { orgs: perOrg.map((o) => o.org), repos: perOrg.flatMap((o) => o.repos) };
}

interface GitHubRepo {
  id: number;
  full_name: string;
  permissions?: { admin?: boolean; maintain?: boolean; push?: boolean; triage?: boolean; pull?: boolean };
}

async function readRepos(installation: Installation, token: string, fetchImpl: typeof fetch): Promise<GitHubAccess['repos']> {
  const path = `/user/installations/${installation.installationId}/repositories`;
  const repos = await ifPermitted(() => readPages<GitHubRepo>(path, 'repositories', token, fetchImpl), []);
  return repos.flatMap((r) => {
    const permission = strongest(r.permissions);
    const owner = parseRepoSlug(r.full_name)?.owner;
    if (permission === null || owner === undefined || repoKey(owner) !== repoKey(installation.login)) return [];
    return [{ repo: r.full_name, repoId: String(r.id), orgId: installation.orgId, permission }];
  });
}

/**
 * An owner of the organization, or the personal account itself, is an admin.
 * GitHub also lists an installation to whoever may use one of its repos, so
 * somebody it does not call an active member is a collaborator from outside.
 */
async function readRole(installation: Installation, user: GitHubUser, token: string, fetchImpl: typeof fetch): Promise<OrgRole> {
  if (installation.accountType === 'User') return installation.orgId === user.id ? 'admin' : 'collaborator';
  const membership = await ifPermitted(
    () =>
      githubRequest<{ role: string; state: string }>(
        { path: `/user/memberships/orgs/${encodeURIComponent(installation.login)}`, token, operation: 'read org membership' },
        fetchImpl,
      ),
    null,
  );
  if (membership?.state !== 'active') return 'collaborator';
  return membership.role === 'admin' ? 'admin' : 'member';
}

function strongest(permissions: GitHubRepo['permissions']): RepoPermission | null {
  if (permissions?.admin) return 'admin';
  if (permissions?.maintain || permissions?.push) return 'write';
  if (permissions?.triage || permissions?.pull) return 'read';
  return null;
}

/** `read`'s answer, or `refused` when GitHub says this user may not ask. Outages and rate limits still throw. */
async function ifPermitted<T, R>(read: () => Promise<T>, refused: R): Promise<T | R> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof GitHubApiError && (err.status === 404 || (err.status === 403 && !isRateLimited(err)))) return refused;
    throw err;
  }
}

/** Everything a list endpoint has. */
export async function readPages<T>(path: string, member: string | null, token: string, fetchImpl: typeof fetch): Promise<T[]> {
  const items: T[] = [];
  await eachPage<T>(path, member, token, fetchImpl, (page) => void items.push(...page));
  return items;
}

/**
 * Give `take` every page of a list endpoint in order, so that a long list need not
 * be held whole. Pages after the first are read a few at a time where GitHub says
 * how many there are.
 */
export async function eachPage<T>(path: string, member: string | null, token: string, fetchImpl: typeof fetch, take: (page: T[]) => void | Promise<void>): Promise<void> {
  const read = async (page: number): Promise<{ items: T[]; total: number | null }> => {
    const query = `${path.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`;
    const body = await githubRequest<unknown>({ path: `${path}${query}`, token, operation: `list ${path}` }, fetchImpl);
    if (member === null) return { items: body as T[], total: null };
    const wrapped = body as Record<string, unknown>;
    return { items: wrapped[member] as T[], total: (wrapped['total_count'] as number | undefined) ?? null };
  };
  const first = await read(1);
  await take(first.items);
  if (first.total === null) {
    for (let page = 2, last = first.items.length; last >= PAGE && page <= MAX_PAGES; page++) {
      const next = await read(page);
      await take(next.items);
      last = next.items.length;
    }
    return;
  }
  const pages = Math.min(Math.ceil(first.total / PAGE), MAX_PAGES);
  for (let page = 2; page <= pages; page += PAGES_AT_ONCE) {
    const batch = Array.from({ length: Math.min(PAGES_AT_ONCE, pages - page + 1) }, (_, i) => read(page + i));
    for (const { items } of await Promise.all(batch)) await take(items);
  }
}
