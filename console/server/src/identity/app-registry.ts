/**
 * The one GitHub App this deployment acts as: from the environment when the host
 * provisions it, otherwise from the sealed row the manifest flow stored.
 *
 * The values here are the App's live secrets. They go to GitHub and nowhere
 * else: no route returns them and no error or log line includes them.
 */

import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { corelliaGithubApp } from '../db/schema.js';
import type { GitHubAppKey, SecretBox } from '../factory.js';

export interface GitHubApp extends GitHubAppKey {
  slug: string;
  clientId: string;
  clientSecret: string;
  /** Null when the host provisioned the App without one; webhooks are then refused. */
  webhookSecret: string | null;
}

/** What GitHub returns for a newly created App, beyond the live secrets. */
export interface NewGitHubApp extends GitHubApp {
  name: string;
  ownerLogin: string;
  /** The GitHub account id of whoever owns the App, when GitHub named one. */
  ownerId: string | null;
}

/** How long "there is no App" is believed before the database is asked again. */
const ABSENT_FOR_MS = 5_000;

const ENV_REQUIRED = ['GITHUB_APP_ID', 'GITHUB_APP_SLUG', 'GITHUB_APP_CLIENT_ID', 'GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_PRIVATE_KEY'] as const;

/** The App from `GITHUB_APP_*`, or null when none is set. A partial set is an error, not a fallback. */
export function appFromEnv(env: Readonly<Record<string, string | undefined>>): GitHubApp | null {
  const read = (name: string): string => env[name]?.trim() ?? '';
  const missing = ENV_REQUIRED.filter((name) => read(name) === '');
  if (missing.length === ENV_REQUIRED.length) return null;
  if (missing.length > 0) throw new Error(`the GitHub App environment is incomplete; also set ${missing.join(', ')}`);
  return {
    appId: read('GITHUB_APP_ID'),
    slug: read('GITHUB_APP_SLUG'),
    clientId: read('GITHUB_APP_CLIENT_ID'),
    clientSecret: read('GITHUB_APP_CLIENT_SECRET'),
    // An env file holds a PEM on one line, with its line breaks written as \n.
    privateKey: read('GITHUB_APP_PRIVATE_KEY').replace(/\\n/g, '\n'),
    webhookSecret: read('GITHUB_APP_WEBHOOK_SECRET') || null,
  };
}

export class AppRegistry {
  readonly #db: NodePgDatabase;
  readonly #box: SecretBox;
  readonly #now: () => number;
  #app: GitHubApp | null;
  #absentUntil = 0;

  constructor(deps: { db: NodePgDatabase; box: SecretBox; now: () => number; fromEnv: GitHubApp | null }) {
    this.#db = deps.db;
    this.#box = deps.box;
    this.#now = deps.now;
    this.#app = deps.fromEnv;
  }

  /** The configured App, or null while there is none. */
  async current(): Promise<GitHubApp | null> {
    if (this.#app !== null || this.#now() < this.#absentUntil) return this.#app;
    const [row] = await this.#db.select().from(corelliaGithubApp).limit(1);
    if (row === undefined) {
      this.#absentUntil = this.#now() + ABSENT_FOR_MS;
      return null;
    }
    this.#app = {
      appId: row.appId,
      slug: row.slug,
      clientId: row.clientId,
      clientSecret: this.#box.open(row.clientSecretSealed, 'github-app:client-secret'),
      webhookSecret: row.webhookSecretSealed === null ? null : this.#box.open(row.webhookSecretSealed, 'github-app:webhook-secret'),
      privateKey: this.#box.open(row.privateKeySealed, 'github-app:private-key'),
    };
    return this.#app;
  }

  /** The App to act as. Throws while there is none. */
  async required(): Promise<GitHubApp> {
    const app = await this.current();
    if (app === null) throw new Error('no GitHub App is configured');
    return app;
  }

  /** Store a newly created App. False when this deployment already has one, which is kept. */
  async adopt(app: NewGitHubApp): Promise<boolean> {
    if ((await this.current()) !== null) return false;
    const stored = await this.#db
      .insert(corelliaGithubApp)
      .values({
        id: 1,
        appId: app.appId,
        slug: app.slug,
        name: app.name,
        ownerLogin: app.ownerLogin,
        ownerId: app.ownerId,
        clientId: app.clientId,
        clientSecretSealed: this.#box.seal(app.clientSecret, 'github-app:client-secret'),
        webhookSecretSealed: app.webhookSecret === null ? null : this.#box.seal(app.webhookSecret, 'github-app:webhook-secret'),
        privateKeySealed: this.#box.seal(app.privateKey, 'github-app:private-key'),
        createdAt: this.#now(),
      })
      .onConflictDoNothing()
      .returning({ id: corelliaGithubApp.id });
    this.#absentUntil = 0;
    return stored.length > 0;
  }
}
