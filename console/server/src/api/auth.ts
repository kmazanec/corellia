/**
 * Authentication for the control plane: turns a request into a {@link Caller}.
 *
 * The operator token (ADR-026's `FRONT_DOOR_TOKEN`), compared in constant time,
 * identifies the machine. Without an `Authorization` header, a session cookie
 * identifies a signed-in user, once a GitHub App is configured. A browser sends
 * cookies on its own, so a cookie may change something only when the request
 * comes from the console's own pages.
 */

import { createHash, timingSafeEqual } from 'node:crypto';

import type { Context, MiddlewareHandler } from 'hono';

import type { Identity } from '../identity/identity.js';
import { MACHINE, SignedInUser, type Caller } from './caller.js';

/** What every authenticated route finds on its context. */
export interface ApiEnv {
  Variables: { caller: Caller };
}

export interface AuthDeps {
  token: string;
  identity?: Identity | undefined;
}

export type Identify = (c: Context) => Promise<Caller | 'rejected' | null>;

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

/** Works out who is calling: null for nobody, `rejected` for a credential that is wrong. */
export function identifier({ token, identity }: AuthDeps): Identify {
  const expected = digest(token);
  return async (c) => {
    const header = c.req.header('authorization');
    if (header !== undefined) {
      const presented = header.startsWith('Bearer ') ? header.slice(7) : '';
      return presented !== '' && timingSafeEqual(digest(presented), expected) ? MACHINE : 'rejected';
    }
    const cookie = identity?.cookies.session(c);
    if (identity === undefined || !cookie || (await identity.apps.current()) === null) return null;
    const session = await identity.sessions.find(cookie);
    return session === null ? null : new SignedInUser(session, identity);
  };
}

export const changesSomething = (method: string): boolean => method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';

/** Admits only identified callers, and refuses a cookie-carried change from another site. */
export function authenticate(identify: Identify, identity: Identity | undefined): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const caller = await identify(c);
    if (caller === null || caller === 'rejected') return c.json({ error: 'unauthorized' }, 401);
    if (caller.kind === 'user') {
      if (changesSomething(c.req.method) && !isFromConsole(c, identity!)) return c.json({ error: 'cross-site request refused' }, 403);
      c.header('cache-control', 'private, no-store');
    }
    c.set('caller', caller);
    await next();
  };
}

/** Browsers attach `Origin` to every such request and pages cannot forge it, so an absent one is refused too. */
function isFromConsole(c: Context, identity: Identity): boolean {
  return c.req.header('origin') === identity.originOf(c);
}
