/**
 * The console's cookies.
 *
 * Every cookie is httpOnly, SameSite=Lax, scoped to `/`, and on HTTPS carries the
 * `__Host-` prefix, so a browser accepts it only from this exact host: a sibling
 * subdomain cannot plant one. Lax, not Strict, because GitHub sends browsers back
 * with a top-level navigation that must carry them.
 *
 * Steps that leave for GitHub and return keep their state in a short-lived sealed
 * cookie instead of on the server, so any control-plane replica can finish them.
 * Each kind is sealed under its own context: one can never stand in for another.
 */

import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';

import type { SecretBox } from '../factory.js';
import type { OriginOf } from './public-origin.js';

type FlowKind = 'oauth' | 'app-setup' | 'admin-claim';

/** What each flow carries between leaving for GitHub and returning. */
interface FlowState {
  oauth: { state: string; verifier: string; returnTo: string };
  'app-setup': { state: string };
  'admin-claim': Record<string, never>;
}

const SESSION = 'session';

export class ConsoleCookies {
  readonly #box: SecretBox;
  readonly #originOf: OriginOf;
  readonly #now: () => number;

  constructor(deps: { box: SecretBox; originOf: OriginOf; now: () => number }) {
    this.#box = deps.box;
    this.#originOf = deps.originOf;
    this.#now = deps.now;
  }

  session(c: Context): string | undefined {
    return getCookie(c, this.#name(c, SESSION));
  }

  setSession(c: Context, value: string, maxAgeMs: number): void {
    this.#write(c, SESSION, value, maxAgeMs);
  }

  clearSession(c: Context): void {
    this.#write(c, SESSION, '', 0);
  }

  begin<K extends FlowKind>(c: Context, kind: K, state: FlowState[K], ttlMs: number): void {
    const body = JSON.stringify({ state, expiresAt: this.#now() + ttlMs });
    this.#write(c, kind, this.#box.seal(body, `cookie:${kind}`), ttlMs);
  }

  /** The flow's state if this browser began it and it has not expired. Clears the cookie either way. */
  finish<K extends FlowKind>(c: Context, kind: K): FlowState[K] | null {
    const sealed = getCookie(c, this.#name(c, kind));
    if (sealed === undefined) return null;
    this.#write(c, kind, '', 0);
    try {
      const { state, expiresAt } = JSON.parse(this.#box.open(sealed, `cookie:${kind}`)) as { state: FlowState[K]; expiresAt: number };
      return expiresAt > this.#now() ? state : null;
    } catch {
      return null;
    }
  }

  #write(c: Context, name: string, value: string, maxAgeMs: number): void {
    setCookie(c, this.#name(c, name), value, {
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: this.#secure(c),
      maxAge: Math.floor(maxAgeMs / 1000),
    });
  }

  #name(c: Context, name: string): string {
    return `${this.#secure(c) ? '__Host-' : ''}corellia-${name}`;
  }

  #secure(c: Context): boolean {
    return this.#originOf(c).startsWith('https:');
  }
}
