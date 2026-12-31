/**
 * The origin browsers reach the console at. Cookies' `Secure` flag, OAuth
 * redirect URLs, the App manifest, and the cross-site request check all use it.
 *
 * `CORELLIA_PUBLIC_URL` decides it when set, and request headers are then never
 * consulted. Without it, the origin is the one the request was addressed to;
 * `X-Forwarded-Proto` and `X-Forwarded-Host` are believed only from a proxy on
 * this machine, because anyone else could write them.
 */

import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';

export type OriginOf = (c: Context) => string;
export type PeerAddress = (c: Context) => string | undefined;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether cookies and OAuth codes are safe on this origin: HTTPS, or this machine. */
export function isTrustworthyOrigin(origin: string): boolean {
  const url = new URL(origin);
  return url.protocol === 'https:' || LOCAL_HOSTS.has(url.hostname);
}

/** Validate `CORELLIA_PUBLIC_URL`: an origin with no path, HTTPS unless it is this machine. */
export function parsePublicUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`CORELLIA_PUBLIC_URL is not a URL: ${raw}`);
  }
  const bare = url.pathname === '/' && url.search === '' && url.hash === '' && url.username === '' && url.password === '';
  if (!bare || !/^https?:$/.test(url.protocol)) {
    throw new Error(`CORELLIA_PUBLIC_URL must be an origin with no path, such as https://corellia.example.com (got ${raw})`);
  }
  if (!isTrustworthyOrigin(url.origin)) {
    throw new Error('CORELLIA_PUBLIC_URL must use https (http is accepted only for localhost)');
  }
  return url.origin;
}

export function originResolver(publicUrl: string | undefined, peerAddress: PeerAddress = socketPeer): OriginOf {
  if (publicUrl !== undefined && publicUrl.trim() !== '') {
    const fixed = parsePublicUrl(publicUrl);
    return () => fixed;
  }
  return (c) => {
    const direct = new URL(c.req.url);
    if (!isLoopback(peerAddress(c))) return direct.origin;
    const proto = nearestHop(c.req.header('x-forwarded-proto')) ?? direct.protocol.slice(0, -1);
    const host = nearestHop(c.req.header('x-forwarded-host')) ?? direct.host;
    if (!/^https?$/.test(proto) || !/^[A-Za-z0-9.:[\]-]+$/.test(host)) return direct.origin;
    return URL.canParse(`${proto}://${host}`) ? new URL(`${proto}://${host}`).origin : direct.origin;
  };
}

/**
 * A same-origin path to land on after sign-in, or `/`. Anything a browser could
 * read as another site (`//host`, `/\host`, a scheme) or as an API call is refused.
 */
export function safeReturnPath(raw: string | undefined): string {
  if (raw === undefined || !/^\/(?![/\\])[^\\\u0000-\u001f]*$/.test(raw)) return '/';
  const url = new URL(raw, 'https://console.invalid');
  if (url.origin !== 'https://console.invalid' || /^\/+api(\/|$)/i.test(url.pathname) || url.pathname.startsWith('//')) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}

function socketPeer(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    // Not served over a socket (an in-process request): no peer to trust.
    return undefined;
  }
}

function isLoopback(address: string | undefined): boolean {
  if (address === undefined) return false;
  const ip = address.replace(/^::ffff:/i, '');
  return ip === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip);
}

/** The value the nearest proxy wrote: the last entry of a comma-separated list. */
function nearestHop(header: string | undefined): string | undefined {
  const last = header?.split(',').at(-1)?.trim();
  return last === undefined || last === '' ? undefined : last;
}
