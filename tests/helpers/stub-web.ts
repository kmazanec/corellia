/**
 * A canned web for tests: pages keyed by URL, served through the injected
 * transport and resolver so nothing reaches the network. Every request is
 * recorded.
 */

import type { WebFetchDeps } from '../../src/engine/guarded-fetch.js';
import type { HostResolver } from '../../src/engine/web-security.js';
import type { WebFetchInit } from '../../src/engine/web-transport.js';

export interface StubPage {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Uint8Array | AsyncIterable<Uint8Array>;
}

export interface StubWeb {
  deps: Required<Pick<WebFetchDeps, 'transport' | 'resolve' | 'env'>> & WebFetchDeps;
  requests: { url: string; init: WebFetchInit }[];
  /** The served pages. Change an entry to change what the next request sees. */
  pages: Record<string, StubPage>;
}

export function stubWeb(
  pages: Record<string, StubPage>,
  opts: { resolve?: HostResolver; env?: NodeJS.ProcessEnv; now?: () => number } = {},
): StubWeb {
  const requests: StubWeb['requests'] = [];
  return {
    pages,
    requests,
    deps: {
      env: opts.env ?? {},
      resolve: opts.resolve ?? (async () => ['93.184.216.34']),
      ...(opts.now !== undefined ? { now: opts.now } : {}),
      transport: async (url, init) => {
        requests.push({ url, init });
        const page = pages[url];
        if (page === undefined) throw new Error(`nothing served at ${url}`);
        const headers = new Map(Object.entries(page.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
        return {
          status: page.status ?? 200,
          headers: { get: (name) => headers.get(name.toLowerCase()) ?? null },
          body: chunks(page.body ?? ''),
        };
      },
    },
  };
}

function chunks(body: NonNullable<StubPage['body']>): AsyncIterable<Uint8Array> {
  if (typeof body !== 'string' && !(body instanceof Uint8Array)) return body;
  return (async function* () {
    yield typeof body === 'string' ? Buffer.from(body, 'utf-8') : body;
  })();
}
