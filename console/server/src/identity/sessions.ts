/**
 * Server-side sessions for people signed in with GitHub.
 *
 * The browser holds a random value; the database holds only its SHA-256, so a
 * copy of the table opens nothing. The user's GitHub tokens are sealed under the
 * session's own id. An access token is refreshed when it expires, and a refresh
 * GitHub refuses ends the session. GitHub accepts each refresh token once, so
 * refreshes of one session are serialised by a lock on its row, across replicas.
 */

import { createHash } from 'node:crypto';

import { eq, lt } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { corelliaSessions, corelliaUsers } from '../db/schema.js';
import type { SecretBox } from '../factory.js';
import type { AppRegistry } from './app-registry.js';
import type { GitHubUser } from './github-access.js';
import { OAuthRefused, randomToken, refreshTokens, type OAuthDeps, type UserTokens } from './github-oauth.js';

/** A session lasts this long from sign-in, however active it is. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
/** An access token this close to expiry is replaced before use. */
const REFRESH_MARGIN_MS = 60_000;

export interface Session {
  /** The stored id: a hash, not the cookie value. */
  id: string;
  user: GitHubUser & { factoryAdmin: boolean };
}

/** The session is over: signed out, expired, or no longer honoured by GitHub. */
export class SessionEnded extends Error {
  constructor() {
    super('the session has ended');
    this.name = 'SessionEnded';
  }
}

type SessionRow = typeof corelliaSessions.$inferSelect;

export class Sessions {
  readonly #db: NodePgDatabase;
  readonly #box: SecretBox;
  readonly #apps: AppRegistry;
  readonly #oauth: OAuthDeps;
  readonly #now: () => number;
  readonly #refreshing = new Map<string, Promise<string>>();

  constructor(deps: { db: NodePgDatabase; box: SecretBox; apps: AppRegistry; oauth: OAuthDeps }) {
    this.#db = deps.db;
    this.#box = deps.box;
    this.#apps = deps.apps;
    this.#oauth = deps.oauth;
    this.#now = deps.oauth.now;
  }

  /** Start a session for `user`. Returns the cookie value, which is stored nowhere. */
  async open(user: GitHubUser, tokens: UserTokens): Promise<string> {
    const cookie = randomToken();
    const id = sessionId(cookie);
    const now = this.#now();
    await this.#db.delete(corelliaSessions).where(lt(corelliaSessions.expiresAt, now));
    await this.#db.insert(corelliaSessions).values({
      id,
      userId: user.id,
      ...this.#sealed(id, tokens),
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
    });
    return cookie;
  }

  /** The live session behind a cookie, or null. */
  find(cookie: string): Promise<Session | null> {
    return this.resume(sessionId(cookie));
  }

  /** The live session with this id, or null. Replaces an expired access token on the way. */
  async resume(id: string): Promise<Session | null> {
    const [found] = await this.#db
      .select({ row: corelliaSessions, user: corelliaUsers })
      .from(corelliaSessions)
      .innerJoin(corelliaUsers, eq(corelliaUsers.id, corelliaSessions.userId))
      .where(eq(corelliaSessions.id, id));
    if (found === undefined) return null;
    if (found.row.expiresAt <= this.#now()) {
      await this.close(id);
      return null;
    }
    if (this.#stale(found.row)) {
      try {
        await this.accessToken(id);
      } catch (err) {
        if (err instanceof SessionEnded) return null;
        // GitHub is unreachable. The session stands; whatever needs a live answer will fail on its own.
      }
    }
    return { id, user: { id: found.user.id, login: found.user.login, factoryAdmin: found.user.factoryAdmin } };
  }

  /** A working GitHub token for the session's user. Throws {@link SessionEnded} when there can be none. */
  accessToken(id: string): Promise<string> {
    const running = this.#refreshing.get(id);
    if (running) return running;
    const token = this.#readOrRefresh(id).finally(() => this.#refreshing.delete(id));
    this.#refreshing.set(id, token);
    return token;
  }

  async close(id: string): Promise<void> {
    await this.#db.delete(corelliaSessions).where(eq(corelliaSessions.id, id));
  }

  async closeCookie(cookie: string): Promise<void> {
    await this.close(sessionId(cookie));
  }

  async closeAllFor(userId: string): Promise<void> {
    await this.#db.delete(corelliaSessions).where(eq(corelliaSessions.userId, userId));
  }

  async #readOrRefresh(id: string): Promise<string> {
    const [row] = await this.#db.select().from(corelliaSessions).where(eq(corelliaSessions.id, id));
    const token = row === undefined ? null : this.#stale(row) ? await this.#refresh(id) : this.#unseal(row.accessTokenSealed, `session:${id}:access`);
    if (token !== null) return token;
    await this.close(id);
    throw new SessionEnded();
  }

  /** Spend the refresh token under a lock on the row. Null when GitHub, or the row, leaves nothing to refresh with. */
  async #refresh(id: string): Promise<string | null> {
    const app = await this.#apps.current();
    if (app === null) return null;
    return this.#db.transaction(async (tx) => {
      const [row] = await tx.select().from(corelliaSessions).where(eq(corelliaSessions.id, id)).for('update');
      if (row === undefined) return null;
      if (!this.#stale(row)) return this.#unseal(row.accessTokenSealed, `session:${id}:access`);
      const refreshToken = row.refreshTokenSealed === null ? null : this.#unseal(row.refreshTokenSealed, `session:${id}:refresh`);
      if (refreshToken === null) return null;
      try {
        const tokens = await refreshTokens(app, refreshToken, this.#oauth);
        await tx.update(corelliaSessions).set(this.#sealed(id, tokens)).where(eq(corelliaSessions.id, id));
        return tokens.accessToken;
      } catch (err) {
        if (err instanceof OAuthRefused) return null;
        throw err;
      }
    });
  }

  /** The secret, or null when it was sealed under another key or for another row. */
  #unseal(sealed: string, context: string): string | null {
    try {
      return this.#box.open(sealed, context);
    } catch {
      return null;
    }
  }

  #stale(row: Pick<SessionRow, 'accessExpiresAt'>): boolean {
    return row.accessExpiresAt !== null && row.accessExpiresAt - REFRESH_MARGIN_MS <= this.#now();
  }

  #sealed(id: string, tokens: UserTokens): Pick<SessionRow, 'accessTokenSealed' | 'refreshTokenSealed' | 'accessExpiresAt'> {
    return {
      accessTokenSealed: this.#box.seal(tokens.accessToken, `session:${id}:access`),
      refreshTokenSealed: tokens.refreshToken === null ? null : this.#box.seal(tokens.refreshToken, `session:${id}:refresh`),
      accessExpiresAt: tokens.accessExpiresAt,
    };
  }
}

const sessionId = (cookie: string): string => createHash('sha256').update(cookie).digest('hex');
