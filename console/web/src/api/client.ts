/**
 * The typed control-plane client. `hc<AppType>` derives every request and
 * response type from the server's route declarations (ADR-050), so the web app
 * and the API cannot drift silently.
 */

import { hc } from 'hono/client';

import type { AppType } from '../factory';
import { getToken, setToken } from './token';

export class Unauthorized extends Error {}

/** The control plane said no, or not now, and why: a sentence written for whoever asked. */
export class Refusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const api = hc<AppType>('/', {
  fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const token = getToken();
    if (token) headers.set('authorization', `Bearer ${token}`);
    const res = await fetch(input, { ...init, headers });
    if (res.status === 401) {
      setToken(null);
      throw new Unauthorized('not signed in');
    }
    return res;
  },
}).api;

type Answer = { ok: boolean; status: number; json(): Promise<unknown> };
type SuccessBody<R> = R extends { json(): Promise<infer T> } ? Exclude<T, { error: string }> : never;

/** Parse a JSON response, turning non-2xx into an error the query layer shows. */
export async function json<R extends Answer>(res: R): Promise<SuccessBody<R>> {
  await accepted(res);
  return (await res.json()) as SuccessBody<R>;
}

/** Throw unless the control plane did what was asked, with its own sentence when it gave one. */
export async function accepted(res: Answer): Promise<void> {
  if (res.ok) return;
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  throw typeof body?.error === 'string' ? new Refusal(res.status, body.error) : new Error(`control plane answered ${res.status}`);
}

/**
 * Whether to ask again after `failures` failures. An answer that gives its reason
 * stands, except that one saying "not now" is asked once more.
 */
export function worthRetrying(failures: number, error: Error): boolean {
  if (error instanceof Unauthorized) return false;
  if (error instanceof Refusal) return error.status === 503 && failures < 1;
  return failures < 3;
}
