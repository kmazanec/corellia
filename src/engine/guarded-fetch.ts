/**
 * One guarded GET, shared by every tool that reaches outside: `web_fetch`,
 * `web_search`, `fetch_resource`, and the re-check of a recorded external fact.
 *
 * Each hop is vetted in full before a socket opens — https, no credentials, the
 * operator block list, the caller's own URL rule, and every resolved address —
 * and the connection goes to an address that was vetted. Redirects are followed
 * here, not by the transport, so a public URL cannot bounce into the private
 * network or off an allow-list. The size cap stops the download as it streams,
 * and one deadline covers the whole exchange: name lookup, every hop, and the
 * body.
 */

import { createHash } from 'node:crypto';
import {
  bareHost,
  extraBlockedHosts,
  realHostResolver,
  vetResolvedHost,
  vetUrl,
  type HostResolver,
} from './web-security.js';
import {
  pinnedHttpsTransport,
  type WebFetchResponse,
  type WebFetchTransport,
} from './web-transport.js';

/** Redirects followed before a fetch is refused. */
export const WEB_FETCH_MAX_REDIRECTS = 5;

/** Injected parts: real values in assembly, stubs in tests. */
export interface WebFetchDeps {
  transport?: WebFetchTransport;
  resolve?: HostResolver;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

/** The limits and extra rules one kind of fetch runs under. */
export interface FetchPolicy {
  /** The `Accept` header. */
  accept: string;
  maxBytes: number;
  timeLimitMs: number;
  /** Past `maxBytes`: keep what was read and flag it, or refuse the whole fetch. */
  oversize: 'truncate' | 'refuse';
  /** An extra rule applied to every hop's URL. Returns a refusal reason, or null. */
  admitUrl?: (url: URL) => string | null;
  /** A rule on the final response's type, applied before the body is read. */
  admitContentType?: (contentType: string | null) => string | null;
}

export interface FetchedBody {
  /** The URL that was asked for. */
  url: string;
  /** The URL that answered, after redirects. */
  finalUrl: string;
  contentType: string | null;
  bytes: Buffer;
  /** sha256 (hex) of `bytes`. */
  sha256: string;
  truncated: boolean;
  /** Wall-clock ms at which the body had been read. */
  retrievedAt: number;
}

export type FetchOutcome = { ok: true; value: FetchedBody } | { ok: false; reason: string };

/** Fetch one URL under `policy`. A refusal or failure comes back as a reason, never a throw. */
export async function guardedFetch(
  rawUrl: string,
  policy: FetchPolicy,
  deps: WebFetchDeps = {},
): Promise<FetchOutcome> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), policy.timeLimitMs);
  try {
    return await followRedirects(rawUrl, policy, deps, deadline.signal);
  } catch (err) {
    return {
      ok: false,
      reason: deadline.signal.aborted
        ? `the request exceeded the ${policy.timeLimitMs}ms time limit`
        : `the request failed (${err instanceof Error ? err.message : String(err)})`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function followRedirects(
  rawUrl: string,
  policy: FetchPolicy,
  deps: WebFetchDeps,
  signal: AbortSignal,
): Promise<FetchOutcome> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= WEB_FETCH_MAX_REDIRECTS; hop++) {
    const opened = await openHop(currentUrl, policy, deps, signal);
    if (!opened.ok) return opened;
    const { url, response } = opened;
    try {
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (location === null || location.trim().length === 0) {
          return { ok: false, reason: `${response.status} redirect with no Location header` };
        }
        currentUrl = resolveRedirect(url, location);
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        return { ok: false, reason: `the request returned HTTP ${response.status}` };
      }
      return await readFinalResponse(rawUrl, url, response, policy, deps, signal);
    } finally {
      response.cancel?.();
    }
  }
  return { ok: false, reason: `the request exceeded ${WEB_FETCH_MAX_REDIRECTS} redirects` };
}

type OpenedHop =
  | { ok: true; url: URL; response: WebFetchResponse }
  | { ok: false; reason: string };

/** Vet one hop completely, then send its request. */
async function openHop(
  rawUrl: string,
  policy: FetchPolicy,
  deps: WebFetchDeps,
  signal: AbortSignal,
): Promise<OpenedHop> {
  const vetted = vetUrl(rawUrl, extraBlockedHosts(deps.env));
  if (!vetted.ok) return vetted;

  const refused = policy.admitUrl?.(vetted.url) ?? null;
  if (refused !== null) return { ok: false, reason: refused };

  const host = await abortable(
    vetResolvedHost(bareHost(vetted.url), deps.resolve ?? realHostResolver),
    signal,
  );
  if (!host.ok) return host;

  const transport = deps.transport ?? pinnedHttpsTransport;
  const response = await abortable(
    transport(vetted.url.toString(), {
      signal,
      addresses: host.addresses,
      // The complete header set. No cookie, authorization or other credential is ever sent.
      headers: {
        accept: policy.accept,
        'accept-encoding': 'identity',
        'user-agent': 'Mozilla/5.0 (compatible; document-fetcher/1.0)',
      },
    }),
    signal,
  );
  return { ok: true, url: vetted.url, response };
}

async function readFinalResponse(
  requestedUrl: string,
  finalUrl: URL,
  response: WebFetchResponse,
  policy: FetchPolicy,
  deps: WebFetchDeps,
  signal: AbortSignal,
): Promise<FetchOutcome> {
  const contentType = response.headers.get('content-type');
  const refused = policy.admitContentType?.(contentType) ?? null;
  if (refused !== null) return { ok: false, reason: refused };

  const declared = Number(response.headers.get('content-length') ?? '0');
  if (policy.oversize === 'refuse' && declared > policy.maxBytes) {
    return { ok: false, reason: oversizeReason(policy.maxBytes) };
  }

  const read = await readCapped(response.body, policy.maxBytes, signal);
  if (read.truncated && policy.oversize === 'refuse') {
    return { ok: false, reason: oversizeReason(policy.maxBytes) };
  }
  return {
    ok: true,
    value: {
      url: requestedUrl,
      finalUrl: finalUrl.toString(),
      contentType,
      bytes: read.bytes,
      sha256: createHash('sha256').update(read.bytes).digest('hex'),
      truncated: read.truncated,
      retrievedAt: (deps.now ?? Date.now)(),
    },
  };
}

/** Read a body until it ends or passes `maxBytes`, whichever comes first. */
async function readCapped(
  body: AsyncIterable<Uint8Array>,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ bytes: Buffer; truncated: boolean }> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const iterator = body[Symbol.asyncIterator]();
  for (;;) {
    const next = await abortable(iterator.next(), signal);
    if (next.done === true) return { bytes: Buffer.concat(chunks), truncated: false };
    const room = maxBytes - size;
    if (next.value.length > room) {
      chunks.push(next.value.subarray(0, room));
      return { bytes: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(next.value);
    size += next.value.length;
  }
}

function oversizeReason(maxBytes: number): string {
  return `the body is larger than the ${Math.round(maxBytes / (1024 * 1024))} MB limit`;
}

/** Resolve a redirect Location (absolute or relative) against the current URL. */
function resolveRedirect(base: URL, location: string): string {
  try {
    return new URL(location, base).toString();
  } catch {
    return location;
  }
}

/** Settle with `work`, or reject as soon as `signal` fires even if `work` ignores it. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(new Error('aborted'));
    if (signal.aborted) {
      onAbort();
      work.catch(() => {});
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
