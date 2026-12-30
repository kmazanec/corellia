/**
 * GitHub as the console sees it, held in memory: accounts, the App's
 * installations, who can reach which repo, and the OAuth and App endpoints over
 * them. It checks what GitHub checks (the client secret, PKCE, one-time codes and
 * refresh tokens, the App's JWT signature, an installation token's repo and
 * permissions), so a flow that would fail there fails here. What a repo holds is
 * in `fake-github-repos.ts`, its pull requests in `fake-pull-requests.ts`, and what
 * CI says of its commits in `fake-ci.ts`.
 */

import { createHash, createHmac, createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';

import type { GitHubApp } from '../src/identity/app-registry.js';
import { FakeCi } from './fake-ci.js';
import { FakeRepos, type RepoAnswer } from './fake-github-repos.js';
import { FakePullRequests, githubTime } from './fake-pull-requests.js';

export type Permission = 'pull' | 'triage' | 'push' | 'maintain' | 'admin';

interface Account {
  id: number;
  login: string;
  type: 'Organization' | 'User';
}

interface Repo {
  id: number;
  full_name: string;
  default_branch: string;
  language: string | null;
}

interface Installation {
  id: number;
  account: Account;
  repos: Set<string>;
  suspended_at: string | null;
  /** What its owner has let the App do. */
  permissions: Record<string, 'read' | 'write'>;
}

/** What an installation token is asked for: repos by name or by id, and what it may do there. */
interface MintRequest {
  repositories?: string[];
  repository_ids?: number[];
  permissions?: Record<string, 'read' | 'write'>;
}

/** What an installation token reaches. */
interface InstallationToken {
  repos: Repo[];
  permissions: Installation['permissions'];
  expiresAt: number;
}

const GRANTED = {
  contents: 'write',
  pull_requests: 'write',
  metadata: 'read',
  checks: 'read',
  actions: 'read',
  statuses: 'read',
  issues: 'read',
  members: 'read',
} as const;

/** How the endpoint about one collaborator names what they were given. */
const LEGACY_ROLES = { pull: 'read', triage: 'read', push: 'write', maintain: 'write', admin: 'admin' } as const;

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

export const APP: GitHubApp = {
  appId: '4242',
  slug: 'corellia-test',
  clientId: 'Iv1.test',
  clientSecret: 'client-secret-value',
  webhookSecret: 'webhook-secret-value',
  privateKey,
};

const json = (body: unknown, status = 200): Response => Response.json(body, { status });
const secret = (prefix: string): string => `${prefix}_${randomBytes(12).toString('hex')}`;

export class FakeGitHub {
  /** Every request path, in order. */
  readonly calls: string[] = [];
  /** While true, every request fails as if GitHub could not be reached. */
  down = false;
  /** Runs once each answer is decided and before it is sent: what changes now, the caller learns too late. */
  onAnswer: ((path: string) => void | Promise<void>) | null = null;
  /** The App a manifest code converts to. */
  readonly manifestCodes = new Set<string>();
  /** Where a branch is, for a test whose git is real. */
  headOf: ((slug: string, branch: string) => string) | null = null;
  /** While set, what every call as an installation is turned down with. */
  refusal: { status: number; headers?: Record<string, string> } | null = null;
  /** Checks, statuses, and runs of GitHub Actions. */
  readonly ci: FakeCi;
  /** Branches, commits, and issues. */
  readonly repos: FakeRepos;
  readonly pulls: FakePullRequests;

  readonly #now: () => number;
  readonly #accounts = new Map<string, Account>();
  readonly #installations = new Map<number, Installation>();
  readonly #repos = new Map<string, Repo>();
  readonly #permissions = new Map<string, Permission>();
  readonly #orgRoles = new Map<string, 'admin' | 'member'>();
  readonly #codes = new Map<string, { userId: number; challenge: string; redirectUri: string }>();
  readonly #access = new Map<string, { userId: number; expiresAt: number }>();
  readonly #refresh = new Map<string, { userId: number; access: string }>();
  readonly #installationTokens = new Map<string, InstallationToken>();
  #nextId = 1000;

  constructor(now: () => number) {
    this.#now = now;
    const repoId = (slug: string) => this.repo(slug).id;
    this.ci = new FakeCi({ time: () => githubTime(now()), commitAt: (slug, ref) => this.repos.commitAt(slug, ref) ?? (this.pulls.has(slug, ref) ? ref : undefined) });
    this.repos = new FakeRepos({ ci: this.ci, repoId });
    this.pulls = new FakePullRequests({
      now,
      repos: this.repos,
      ci: this.ci,
      repoId,
      account: (login) => this.#person(login),
      permission: (login, slug) => this.#collaborator(login, slug),
      headOf: (slug, branch) => this.headOf?.(slug, branch) ?? null,
    });
  }

  user(login: string): Account {
    return this.#account(login, 'User');
  }

  org(login: string): Account {
    return this.#account(login, 'Organization');
  }

  /** Install the App on `account` for `repos` (names, without the owner). */
  install(account: Account, repos: string[]): number {
    const id = this.#nextId++;
    this.#installations.set(id, { id, account, repos: new Set(repos.map((r) => `${account.login}/${r}`)), suspended_at: null, permissions: { ...GRANTED } });
    return id;
  }

  uninstall(installationId: number): void {
    this.#installations.delete(installationId);
  }

  /** The installation's owner has not approved `permission`. */
  withhold(installationId: number, permission: string): void {
    delete this.#installations.get(installationId)!.permissions[permission];
  }

  /** Every token minted for an installation, for checking where none may appear. */
  installationTokens(): string[] {
    return [...this.#installationTokens.keys()];
  }

  /** What each of those tokens may write, and nothing for one that only reads. */
  writable(): string[][] {
    return [...this.#installationTokens.values()].map(({ permissions }) => Object.keys(permissions).filter((name) => permissions[name] === 'write'));
  }

  suspend(installationId: number, suspended = true): void {
    this.#installations.get(installationId)!.suspended_at = suspended ? '2026-12-30T00:00:00Z' : null;
  }

  /** The repo called `fullName`, whose branch and language a test may change. */
  repo(fullName: string): Repo {
    const existing = this.#repos.get(fullName);
    if (existing) return existing;
    const repo = { id: this.#nextId++, full_name: fullName, default_branch: 'main', language: 'TypeScript' };
    this.#repos.set(fullName, repo);
    return repo;
  }

  /** Rename repos all at once, as GitHub's own state after the fact: everything but the name stays. */
  rename(names: Record<string, string>): void {
    const renamed = (name: string) => names[name] ?? name;
    const repos = [...this.#repos.values()];
    this.#repos.clear();
    for (const repo of repos) {
      repo.full_name = renamed(repo.full_name);
      this.#repos.set(repo.full_name, repo);
    }
    for (const i of this.#installations.values()) i.repos = new Set([...i.repos].map(renamed));
    const permissions = [...this.#permissions];
    this.#permissions.clear();
    for (const [key, permission] of permissions) {
      const [user, name] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
      this.#permissions.set(`${user}:${renamed(name)}`, permission);
    }
  }

  /** Change which repos an installation covers. */
  select(installationId: number, repos: string[]): void {
    this.#installations.get(installationId)!.repos = new Set(repos);
  }

  allow(user: Account, repo: string, permission: Permission): void {
    this.#permissions.set(`${user.id}:${repo}`, permission);
  }

  disallow(user: Account, repo: string): void {
    this.#permissions.delete(`${user.id}:${repo}`);
  }

  setRole(user: Account, org: Account, role: 'admin' | 'member'): void {
    this.#orgRoles.set(`${user.id}:${org.login}`, role);
  }

  /** Take `user` out of `org`, with every permission that came from it. */
  removeMember(user: Account, org: Account): void {
    this.#orgRoles.delete(`${user.id}:${org.login}`);
    for (const key of this.#permissions.keys()) if (key.startsWith(`${user.id}:${org.login}/`)) this.#permissions.delete(key);
  }

  /** Withdraw `user`'s authorization of the App: all of their tokens die. */
  revoke(user: Account): void {
    for (const [token, t] of this.#access) if (t.userId === user.id) this.#access.delete(token);
    for (const [token, t] of this.#refresh) if (t.userId === user.id) this.#refresh.delete(token);
  }

  /** `user` approves the authorize page at `url`. Returns where GitHub sends the browser. */
  approve(url: string, user: Account): string {
    const query = new URL(url).searchParams;
    if (query.get('client_id') !== APP.clientId || query.get('code_challenge_method') !== 'S256') throw new Error('GitHub would refuse this authorize URL');
    const code = secret('code');
    const redirectUri = query.get('redirect_uri')!;
    this.#codes.set(code, { userId: user.id, challenge: query.get('code_challenge')!, redirectUri });
    return `${redirectUri}?code=${code}&state=${encodeURIComponent(query.get('state')!)}`;
  }

  /** Headers for a webhook delivery signed with the App's secret. */
  sign(event: string, body: string, webhookSecret = APP.webhookSecret!): Record<string, string> {
    return {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-hub-signature-256': `sha256=${createHmac('sha256', webhookSecret).update(body).digest('hex')}`,
    };
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    this.calls.push(url.pathname);
    if (this.down) throw new TypeError('fetch failed');
    const headers = new Headers(init?.headers);
    const token = headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
    const answer =
      url.host === 'github.com' ? this.#oauth(new URLSearchParams(String(init?.body))) : (this.ci.download(url, headers) ?? this.#api(url, token, init));
    await this.onAnswer?.(url.pathname);
    // Redirects are followed for whoever does not ask to see them, with the headers they sent.
    const next = answer.headers.get('location');
    return next === null || init?.redirect === 'manual' ? answer : this.fetch(next, init);
  };

  #account(login: string, type: Account['type']): Account {
    const existing = this.#accounts.get(login);
    if (existing) return existing;
    const account = { id: this.#nextId++, login, type };
    this.#accounts.set(login, account);
    return account;
  }

  #oauth(form: URLSearchParams): Response {
    if (form.get('client_id') !== APP.clientId || form.get('client_secret') !== APP.clientSecret) return json({ error: 'incorrect_client_credentials' });
    if (form.get('grant_type') === 'refresh_token') {
      const spent = this.#refresh.get(form.get('refresh_token')!);
      if (!spent) return json({ error: 'bad_refresh_token' });
      this.#refresh.delete(form.get('refresh_token')!);
      this.#access.delete(spent.access);
      return this.#issue(spent.userId);
    }
    const code = this.#codes.get(form.get('code')!);
    this.#codes.delete(form.get('code')!);
    const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
    if (!code || code.challenge !== challenge || code.redirectUri !== form.get('redirect_uri')) return json({ error: 'bad_verification_code' });
    return this.#issue(code.userId);
  }

  #issue(userId: number): Response {
    const access = secret('ghu');
    const refresh = secret('ghr');
    this.#access.set(access, { userId, expiresAt: this.#now() + 28_800_000 });
    this.#refresh.set(refresh, { userId, access });
    return json({ access_token: access, refresh_token: refresh, expires_in: 28_800, token_type: 'bearer', scope: '' });
  }

  #api(url: URL, token: string, { method = 'GET', body }: RequestInit = {}): Response {
    const path = url.pathname;
    const conversion = /^\/app-manifests\/([^/]+)\/conversions$/.exec(path);
    if (conversion) return this.#convert(decodeURIComponent(conversion[1]!));
    if (path.startsWith('/app/') || path.endsWith('/installation')) return isAppJwt(token) ? this.#asApp(path, body) : json({ message: 'Bad credentials' }, 401);
    const installed = this.#installationTokens.get(token);
    if (installed) return this.#asInstallation(url, installed, method, body === undefined ? undefined : JSON.parse(String(body)));
    const session = this.#access.get(token);
    if (!session || session.expiresAt <= this.#now()) return json({ message: 'Bad credentials' }, 401);
    return this.#asUser(path, url, [...this.#accounts.values()].find((a) => a.id === session.userId)!);
  }

  #convert(code: string): Response {
    if (!this.manifestCodes.delete(code)) return json({ message: 'Not Found' }, 404);
    const { appId, slug, clientId, clientSecret, webhookSecret } = APP;
    const owner = { login: 'the-operator', id: 1 };
    return json({ id: Number(appId), slug, name: slug, owner, client_id: clientId, client_secret: clientSecret, webhook_secret: webhookSecret, pem: privateKey }, 201);
  }

  #asApp(path: string, body: unknown): Response {
    if (path === '/app/installations') return json([...this.#installations.values()].map(describe));
    const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (mint) return this.#mint(this.#installations.get(Number(mint[1])), JSON.parse(String(body)) as MintRequest);
    const one = /^\/app\/installations\/(\d+)$/.exec(path);
    const repo = /^\/repos\/([^/]+\/[^/]+)\/installation$/.exec(path)?.[1];
    const found = one
      ? this.#installations.get(Number(one[1]))
      : [...this.#installations.values()].find((i) => [...i.repos].some((r) => r.toLowerCase() === repo?.toLowerCase()));
    return found ? json(describe(found)) : json({ message: 'Not Found' }, 404);
  }

  /** An installation token, refused as GitHub refuses one that asks for more than the installation covers or was granted. */
  #mint(installation: Installation | undefined, { repositories = [], repository_ids: ids = [], permissions = {} }: MintRequest): Response {
    if (!installation) return json({ message: 'Not Found' }, 404);
    if (installation.suspended_at) return json({ message: 'This installation has been suspended' }, 403);
    const covered = [...installation.repos].map((name) => this.repo(name));
    const asked = [
      ...repositories.map((name) => covered.find((r) => r.full_name.toLowerCase() === `${installation.account.login}/${name}`.toLowerCase())),
      ...ids.map((id) => covered.find((r) => r.id === id)),
    ];
    const repos = asked.filter((r) => r !== undefined);
    const granted = Object.entries(permissions).every(([name, level]) => (level === 'read' ? name in installation.permissions : installation.permissions[name] === 'write'));
    if (!granted || repos.length < asked.length) return json({ message: 'The permissions or repositories requested are not granted to this installation.' }, 422);
    const token = secret('ghs');
    const expiresAt = this.#now() + 3_600_000;
    this.#installationTokens.set(token, { repos, permissions, expiresAt });
    return json({ token, expires_at: new Date(expiresAt).toISOString() }, 201);
  }

  #asInstallation(url: URL, token: InstallationToken, method: string, body: unknown): Response {
    if (token.expiresAt <= this.#now()) return json({ message: 'Bad credentials' }, 401);
    if (this.refusal !== null) return Response.json({ message: 'Not now' }, this.refusal);
    if (url.pathname === '/installation/repositories') return json({ total_count: token.repos.length, repositories: token.repos });
    const answer = url.pathname === '/graphql' ? this.#graphql(body) : this.#aboutRepo(url, method, body);
    if (answer === null || !token.repos.some((r) => r.full_name === answer.repo)) return json({ message: 'Not Found' }, 404);
    const held = token.permissions[answer.needs];
    if (held === undefined || (answer.write !== undefined && held !== 'write')) return json({ message: 'Resource not accessible by integration' }, 403);
    if (answer.location !== undefined) return new Response(null, { status: answer.status, headers: { location: answer.location } });
    if (answer.paged && answer.status === 200) return page(url, answer.member ?? null, answer.body as unknown[]);
    return json(answer.write?.() ?? answer.body, answer.status);
  }

  #aboutRepo(url: URL, method: string, body: unknown): RepoAnswer | null {
    const [, slug, path = ''] = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname) ?? [];
    return slug === undefined ? null : (this.pulls.answer({ method, slug, path, body }) ?? this.ci.answer(slug, path, url.searchParams) ?? this.repos.answer(url));
  }

  #graphql(body: unknown): RepoAnswer {
    const { variables } = body as { variables: { owner: string; name: string; number: number } };
    const repo = `${variables.owner}/${variables.name}`;
    return { repo, needs: 'pull_requests', status: 200, body: this.pulls.graphql(repo, { variables }) };
  }

  #collaborator(login: string, slug: string) {
    if (!this.#accounts.has(login)) return null;
    const user = this.#person(login);
    const held = this.#permissions.get(`${user.id}:${slug}`);
    return { permission: held === undefined ? ('none' as const) : LEGACY_ROLES[held], user };
  }

  /** Whoever writes on GitHub: a person, or the bot an App acts as. */
  #person(login: string) {
    const { id } = this.#account(login, 'User');
    return { id, login, type: login.endsWith('[bot]') ? ('Bot' as const) : ('User' as const) };
  }

  #asUser(path: string, url: URL, user: Account): Response {
    if (path === '/user') return json({ id: user.id, login: user.login });
    const reachable = (i: Installation) => [...i.repos].filter((r) => this.#permissions.has(`${user.id}:${r}`));
    if (path === '/user/installations') {
      const mine = [...this.#installations.values()].filter((i) => reachable(i).length > 0 || i.account.id === user.id);
      return page(url, 'installations', mine.map(describe));
    }
    const listed = /^\/user\/installations\/(\d+)\/repositories$/.exec(path);
    if (listed) {
      const installation = this.#installations.get(Number(listed[1]));
      if (!installation) return json({ message: 'Not Found' }, 404);
      if (installation.suspended_at) return json({ message: 'This installation has been suspended' }, 403);
      const repos = reachable(installation).map((r) => ({ id: this.repo(r).id, full_name: r, permissions: flags(this.#permissions.get(`${user.id}:${r}`)!) }));
      return page(url, 'repositories', repos);
    }
    const membership = /^\/user\/memberships\/orgs\/(.+)$/.exec(path);
    const role = membership && this.#orgRoles.get(`${user.id}:${decodeURIComponent(membership[1]!)}`);
    return role ? json({ role, state: 'active' }) : json({ message: 'Not Found' }, 404);
  }
}

const describe = ({ id, account, suspended_at }: Installation) => ({ id, account, target_type: account.type, suspended_at });

function flags(permission: Permission): Record<string, boolean> {
  const order: Permission[] = ['pull', 'triage', 'push', 'maintain', 'admin'];
  return Object.fromEntries(order.map((p, i) => [p, i <= order.indexOf(permission)]));
}

function page(url: URL, member: string | null, all: unknown[]): Response {
  const size = Number(url.searchParams.get('per_page') ?? 30);
  const start = (Number(url.searchParams.get('page') ?? 1) - 1) * size;
  const shown = all.slice(start, start + size);
  return json(member === null ? shown : { total_count: all.length, [member]: shown });
}

function isAppJwt(token: string): boolean {
  const [header, claims, signature] = token.split('.');
  if (!header || !claims || !signature) return false;
  const { iss } = JSON.parse(Buffer.from(claims, 'base64url').toString()) as { iss: string };
  return iss === APP.appId && createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, signature, 'base64url');
}
