/**
 * Who is using the console and what GitHub says they may reach (ADR-052), and
 * what their orgs have settled: model keys and enabled repos (ADR-054).
 *
 * This module only assembles the parts: the App, its installations, sessions,
 * the access directory, cookies, webhooks, and settings. It exists when the
 * control plane has a database and a sealing key; until an App is configured,
 * the operator token is still the only way in.
 */

import { eq, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';

import { corelliaGithubApp, corelliaUsers } from '../db/schema.js';
import { ensureControlPlaneSchema, secretBoxFromEnv, type SecretBox } from '../factory.js';
import { GitHubRepos } from '../settings/github-repos.js';
import { ModelKeys } from '../settings/model-keys.js';
import { RepoRegistry } from '../settings/repo-registry.js';
import { AccessDirectory } from './access-directory.js';
import { AppRegistry, appFromEnv, type GitHubApp } from './app-registry.js';
import { ConsoleCookies } from './cookies.js';
import type { GitHubUser } from './github-access.js';
import type { OAuthDeps } from './github-oauth.js';
import { Installations } from './installations.js';
import type { OriginOf } from './public-origin.js';
import { Sessions } from './sessions.js';
import { WebhookHandler } from './webhooks.js';

export interface IdentityDeps {
  pool: pg.Pool;
  box: SecretBox;
  originOf: OriginOf;
  /** The App the host provisioned through `GITHUB_APP_*`, when it did. */
  envApp?: GitHubApp | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export class Identity {
  readonly apps: AppRegistry;
  readonly sessions: Sessions;
  readonly access: AccessDirectory;
  readonly installations: Installations;
  readonly cookies: ConsoleCookies;
  readonly webhooks: WebhookHandler;
  readonly modelKeys: ModelKeys;
  readonly repos: RepoRegistry;
  readonly originOf: OriginOf;
  readonly oauth: OAuthDeps;
  readonly #db: NodePgDatabase;

  constructor({ pool, box, originOf, envApp = null, fetchImpl = fetch, now = Date.now }: IdentityDeps) {
    const db = drizzle(pool);
    this.#db = db;
    this.originOf = originOf;
    this.oauth = { fetchImpl, now };
    this.apps = new AppRegistry({ db, box, now, fromEnv: envApp });
    this.sessions = new Sessions({ db, box, apps: this.apps, oauth: this.oauth });
    this.access = new AccessDirectory({ db, sessions: this.sessions, fetchImpl, now });
    this.installations = new Installations({ db, apps: this.apps, fetchImpl, now });
    this.cookies = new ConsoleCookies({ box, originOf, now });
    this.modelKeys = new ModelKeys({ db, box, fetchImpl, now });
    this.repos = new RepoRegistry({ pool, github: new GitHubRepos({ apps: this.apps, fetchImpl, now }), now });
    this.webhooks = new WebhookHandler({ access: this.access, installations: this.installations, sessions: this.sessions, repos: this.repos });
  }

  /** Bring every org's standing up to date with GitHub, then every enabled repo's. */
  async sync(): Promise<void> {
    await this.installations.sync();
    await this.repos.syncAll();
  }

  /** Record a sign-in. `claimsFactoryAdmin` makes the user a factory admin; nothing here ever takes that away. */
  async recordSignIn(user: GitHubUser, claimsFactoryAdmin: boolean): Promise<void> {
    const now = this.oauth.now();
    await this.#db
      .insert(corelliaUsers)
      .values({ id: user.id, login: user.login, factoryAdmin: claimsFactoryAdmin, createdAt: now, lastSeenAt: now })
      .onConflictDoUpdate({
        target: corelliaUsers.id,
        set: { login: user.login, lastSeenAt: now, factoryAdmin: sql`${corelliaUsers.factoryAdmin} OR ${claimsFactoryAdmin}` },
      });
    await this.access.expireUser(user.id);
  }
}

/**
 * The deployment's identity, from its environment. Undefined when the host has
 * set no `CORELLIA_SECRET_KEY`, which is an error if there is an App to use:
 * the control plane must not start in a mode its operator did not ask for.
 */
export async function openIdentity(deps: {
  pool: pg.Pool;
  env: Readonly<Record<string, string | undefined>>;
  originOf: OriginOf;
}): Promise<Identity | undefined> {
  await ensureControlPlaneSchema(deps.pool);
  const envApp = appFromEnv(deps.env);
  const box = secretBoxFromEnv(deps.env);
  if (box === null) {
    const stored = await drizzle(deps.pool).select({ id: corelliaGithubApp.id }).from(corelliaGithubApp).where(eq(corelliaGithubApp.id, 1));
    if (envApp !== null || stored.length > 0) throw new Error('a GitHub App is configured, so CORELLIA_SECRET_KEY is required');
    return undefined;
  }
  const identity = new Identity({ pool: deps.pool, box, originOf: deps.originOf, envApp });
  await identity.apps.current();
  return identity;
}
