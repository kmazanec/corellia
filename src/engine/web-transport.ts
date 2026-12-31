/**
 * The one place the web tools open a socket. A transport performs a single GET
 * with redirects left to the caller, and hands the body back as a stream so the
 * caller can stop reading at its size cap.
 *
 * The real transport connects only to addresses the caller has already vetted.
 * It never resolves the host name itself, so a name cannot answer with a public
 * address for the check and a private one for the connection. TLS still verifies
 * the certificate against the host name.
 */

import { request } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { isIP, type LookupFunction } from 'node:net';
import { pipeline, type Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

/** The response surface the web tools read from a transport. */
export interface WebFetchResponse {
  status: number;
  /** Case-insensitive header access, matching the platform `Headers` shape. */
  headers: { get(name: string): string | null };
  /** The decoded body, as it arrives. */
  body: AsyncIterable<Uint8Array>;
  /** Drop the connection without reading the rest of the body. */
  cancel?(): void;
}

/** What the web tools pass to a transport for one request. */
export interface WebFetchInit {
  signal: AbortSignal;
  headers: Record<string, string>;
  /** The vetted addresses of the URL's host. The transport connects to one of these. */
  addresses: readonly string[];
}

/** Injectable transport. Tests supply a stub that never touches the network. */
export type WebFetchTransport = (url: string, init: WebFetchInit) => Promise<WebFetchResponse>;

/** The real transport: node's https client, pinned to the vetted addresses. */
export const pinnedHttpsTransport: WebFetchTransport = (url, init) =>
  new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'GET',
        headers: init.headers,
        signal: init.signal,
        agent: false,
        lookup: pinnedLookup(init.addresses),
      },
      (res) => {
        const body = decodedBody(res);
        resolve({
          status: res.statusCode ?? 0,
          headers: { get: (name) => headerValue(res, name) },
          body,
          cancel: () => {
            body.destroy();
            req.destroy();
          },
        });
      },
    );
    req.on('error', reject);
    req.end();
  });

/** A `lookup` that answers every name with the vetted addresses and asks no resolver. */
export function pinnedLookup(addresses: readonly string[]): LookupFunction {
  const records = addresses.map((address) => ({ address, family: isIP(address) }));
  return (hostname, options, callback) => {
    const wanted = options.family === 4 || options.family === 6 ? options.family : null;
    const usable = wanted === null ? records : records.filter((r) => r.family === wanted);
    const first = usable[0];
    if (first === undefined) {
      const error: NodeJS.ErrnoException = new Error(`no vetted address for "${hostname}"`);
      error.code = 'ENOTFOUND';
      callback(error, '', 0);
      return;
    }
    if (options.all === true) callback(null, usable);
    else callback(null, first.address, first.family);
  };
}

function headerValue(res: IncomingMessage, name: string): string | null {
  const value = res.headers[name.toLowerCase()];
  if (value === undefined) return null;
  return Array.isArray(value) ? value.join(', ') : value;
}

/**
 * Requests ask for an unencoded body, but a server may compress anyway. Decoding
 * here means every size cap and digest downstream applies to the decoded bytes,
 * so a small compressed response cannot expand past the cap.
 */
export function decodedBody(res: IncomingMessage): Readable {
  const encoding = (headerValue(res, 'content-encoding') ?? 'identity').trim().toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'br'
        ? createBrotliDecompress()
        : encoding === 'deflate'
          ? createInflate()
          : null;
  // A body the caller abandons still emits errors; nobody is left to hear them.
  const ignore = (): void => {};
  if (decoder === null) return res.on('error', ignore);
  pipeline(res, decoder, ignore);
  return decoder.on('error', ignore);
}
