/**
 * GitHub as the console sees it, held in memory: accounts, the App's
 * installations, who can reach which repo, and the OAuth and App endpoints over
 * them. It checks what GitHub checks (the client secret, PKCE, one-time codes and
 * refresh tokens, the App's JWT signature, an installation token's repo and
 * permissions), so a flow that would fail there fails here. What a repo holds is
 * in `fake-github-repos.ts`.
 */

import { createHash, createHmac, createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';

import type { GitHubApp } from '../src/identity/app-registry.js';
import { FakeRepos } from './fake-github-repos.js';

export type Permission = 'pull' | 'triage' | 'push' | 'maintain' | 'admin';

interface Account {
  id: number;
  login: string;
  type: 'Organization' | 'User';
}

interface Installation {
  id: number;
  account: Account;
  repos: Set<string>;
  suspended_at: string | null;
  /** What its owner has let the App do. */
  permissions: Record<string, 'read' | 'write'>;
}

const GRANTED = { contents: 'write', pull_requests: 'write', metadata: 'read', checks: 'read', issues: 'read', members: 'read' } as const;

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
  /** Branches, commits, checks, and issues. */
  readonly repos = new FakeRepos();

  readonly #now: () => number;
  readonly #accounts = new Map<string, Account>();
  readonly #installations = new Map<number, Installation>();
  readonly #permissions = new Map<string, Permission>();
  readonly #orgRoles = new Map<string, 'admin' | 'member'>();
  readonly #codes = new Map<string, { userId: number; challenge: string; redirectUri: string }>();
  readonly #access = new Map<string, { userId: number; expiresAt: number }>();
  readonly #refresh = new Map<string, { userId: number; access: string }>();
  readonly #installationTokens = new Map<string, { repos: string[]; permissions: string[]; expiresAt: number }>();
  #nextId = 1000;

  constructor(now: () => number) {
    this.#now = now;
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

  suspend(installationId: number, suspended = true): void {
    this.#installations.get(installationId)!.suspended_at = suspended ? '2026-12-30T00:00:00Z' : null;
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
    const token = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? '';
    const answer = url.host === 'github.com' ? this.#oauth(new URLSearchParams(String(init?.body))) : this.#api(url, token, init?.body);
    await this.onAnswer?.(url.pathname);
    return answer;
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

  #api(url: URL, token: string, body: unknown): Response {
    const path = url.pathname;
    const conversion = /^\/app-manifests\/([^/]+)\/conversions$/.exec(path);
    if (conversion) return this.#convert(decodeURIComponent(conversion[1]!));
    if (path.startsWith('/app/') || path.endsWith('/installation')) return isAppJwt(token) ? this.#asApp(path, body) : json({ message: 'Bad credentials' }, 401);
    const installed = this.#installationTokens.get(token);
    if (installed) return this.#asInstallation(url, installed);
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

  #mint(installation: Installation | undefined, { repositories, permissions }: MintRequest): Response {
    if (!installation) return json({ message: 'Not Found' }, 404);
    if (installation.suspended_at) return json({ message: 'This installation has been suspended' }, 403);
    const repos = repositories.map((name) => `${installation.account.login}/${name}`);
    const granted = Object.entries(permissions).every(([name, level]) => level === 'read' ? name in installation.permissions : installation.permissions[name] === 'write');
    if (!granted || !repos.every((r) => installation.repos.has(r))) return json({ message: 'The permissions or repositories requested are not granted to this installation.' }, 422);
    const token = secret('ghs');
    const expiresAt = this.#now() + 3_600_000;
    this.#installationTokens.set(token, { repos, permissions: Object.keys(permissions), expiresAt });
    return json({ token, expires_at: new Date(expiresAt).toISOString() }, 201);
  }

  #asInstallation(url: URL, token: { repos: string[]; permissions: string[]; expiresAt: number }): Response {
    if (token.expiresAt <= this.#now()) return json({ message: 'Bad credentials' }, 401);
    const answer = this.repos.answer(url);
    if (answer === null || !token.repos.includes(answer.repo)) return json({ message: 'Not Found' }, 404);
    if (!token.permissions.includes(answer.needs)) return json({ message: 'Resource not accessible by integration' }, 403);
    return json(answer.body, answer.status);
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
      const repos = reachable(installation).map((r) => ({ full_name: r, permissions: flags(this.#permissions.get(`${user.id}:${r}`)!) }));
      return page(url, 'repositories', repos);
    }
    const membership = /^\/user\/memberships\/orgs\/(.+)$/.exec(path);
    const role = membership && this.#orgRoles.get(`${user.id}:${decodeURIComponent(membership[1]!)}`);
    return role ? json({ role, state: 'active' }) : json({ message: 'Not Found' }, 404);
  }
}

interface MintRequest {
  repositories: string[];
  permissions: Record<string, 'read' | 'write'>;
}

const describe = ({ id, account, suspended_at }: Installation) => ({ id, account, target_type: account.type, suspended_at });

function flags(permission: Permission): Record<string, boolean> {
  const order: Permission[] = ['pull', 'triage', 'push', 'maintain', 'admin'];
  return Object.fromEntries(order.map((p, i) => [p, i <= order.indexOf(permission)]));
}

function page(url: URL, member: string, all: unknown[]): Response {
  const size = Number(url.searchParams.get('per_page') ?? 30);
  const start = (Number(url.searchParams.get('page') ?? 1) - 1) * size;
  return json({ total_count: all.length, [member]: all.slice(start, start + size) });
}

function isAppJwt(token: string): boolean {
  const [header, claims, signature] = token.split('.');
  if (!header || !claims || !signature) return false;
  const { iss } = JSON.parse(Buffer.from(claims, 'base64url').toString()) as { iss: string };
  return iss === APP.appId && createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, signature, 'base64url');
}
