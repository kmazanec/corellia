/**
 * SSRF hygiene for every request the factory makes to a URL a model or a
 * commission supplied: the non-public address ranges, the injectable host
 * resolver, the operator block-list, and URL vetting. This mirrors run_command's
 * "no network to the inside" floor — a fetch must never become a pivot into
 * loopback, a private range, the link-local cloud-metadata endpoint, or another
 * non-public address, and must never leave https or carry a credential.
 *
 * Reasons are plain sentences with no tool name in them; the caller prefixes its
 * own.
 */

import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Resolve a hostname to its addresses. Injectable so tests exercise the denylist
 * without a live DNS server. The real implementation returns every A/AAAA address
 * so a multi-homed host cannot smuggle one public and one private record past the
 * check.
 */
export type HostResolver = (hostname: string) => Promise<string[]>;

/** The real resolver: every A/AAAA record for the host. */
export const realHostResolver: HostResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true });
  return records.map((r) => r.address);
};

// ── Address ranges ───────────────────────────────────────────────────────────

/** IPv4 ranges that are not ordinary public unicast (RFC 6890 and successors). */
const NON_PUBLIC_V4: readonly [string, number][] = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including the metadata endpoint
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
];

/**
 * IPv6 ranges inside global unicast that still lead somewhere non-public, or
 * that embed an IPv4 address the IPv4 table would have to judge.
 */
const NON_PUBLIC_V6: readonly [string, number][] = [
  ['2001::', 23], // IETF protocol assignments, including Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['3fff::', 20], // documentation
];

const nonPublic = new BlockList();
for (const [net, prefix] of NON_PUBLIC_V4) nonPublic.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of NON_PUBLIC_V6) nonPublic.addSubnet(net, prefix, 'ipv6');

const globalUnicastV6 = new BlockList();
globalUnicastV6.addSubnet('2000::', 3, 'ipv6');

/**
 * Whether an IP literal names an address the factory must never reach. IPv4 is
 * public unless listed. IPv6 is the other way round: only global unicast
 * (2000::/3) is reachable, which refuses loopback, link-local, unique-local,
 * multicast, NAT64 and IPv4-mapped forms however they are spelled. Anything that
 * is not an IP literal is refused — the caller resolves the host first.
 */
export function isBlockedAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return nonPublic.check(ip, 'ipv4');
  if (kind === 6) {
    if (ip.includes('%')) return true; // a zone id only ever names a local interface
    return !globalUnicastV6.check(ip, 'ipv6') || nonPublic.check(ip, 'ipv6');
  }
  return true;
}

// ── URL vetting ──────────────────────────────────────────────────────────────

/**
 * Extra hostnames an operator wants refused beyond the IP denylist, from
 * WEB_FETCH_BLOCK_HOSTS (comma-separated, matched case-insensitively against the
 * URL host). The IP denylist is the non-negotiable floor; this only ever ADDS
 * refusals, so an operator cannot open a hole in the private-network block.
 */
export function extraBlockedHosts(source: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = source['WEB_FETCH_BLOCK_HOSTS'];
  if (typeof raw !== 'string' || raw.trim().length === 0) return new Set();
  return new Set(raw.split(',').map((h) => h.trim().toLowerCase()).filter((h) => h.length > 0));
}

/** The host of a parsed URL, without IPv6 brackets or a trailing root dot. */
export function bareHost(url: URL): string {
  const host = url.hostname.toLowerCase();
  const unbracketed = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  return unbracketed.replace(/\.$/, '');
}

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/**
 * Parse and vet a caller-supplied URL: https only, no embedded user or password,
 * not on the operator block list, and not a literal non-public address.
 */
export function vetUrl(raw: string, extraHosts: ReadonlySet<string>): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'the url is not a valid absolute URL' };
  }
  if (url.protocol !== 'https:') {
    return { ok: false, reason: `only https:// URLs are allowed (got ${url.protocol}//)` };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: 'the url carries a user name or password; requests are sent without credentials' };
  }
  const host = bareHost(url);
  if (extraHosts.has(host)) {
    return { ok: false, reason: `host "${host}" is on the operator block list` };
  }
  if (isIP(host) !== 0 && isBlockedAddress(host)) {
    return { ok: false, reason: `address "${host}" is a private/loopback/metadata endpoint` };
  }
  return { ok: true, url };
}

const CREDENTIAL_PARAM =
  /^(sig|signature|(access|auth|id|refresh|security)?[-_]?token|auth|api[-_]?key|key|secret|password|x-(amz|goog)-(signature|credential|security-token))$/i;

/**
 * The first query parameter whose name says it holds a credential, or null. Such
 * a URL must not be written to the event log, a transcript or the repo.
 */
export function credentialParam(url: URL): string | null {
  for (const name of url.searchParams.keys()) {
    if (CREDENTIAL_PARAM.test(name)) return name;
  }
  return null;
}

export type HostCheck = { ok: true; addresses: string[] } | { ok: false; reason: string };

/**
 * Resolve a host once and vet every address it answers with. The caller connects
 * to one of the returned addresses and never resolves the name again, so a name
 * that answers differently a moment later changes nothing (DNS rebinding).
 */
export async function vetResolvedHost(hostname: string, resolve: HostResolver): Promise<HostCheck> {
  if (isIP(hostname) !== 0) {
    return isBlockedAddress(hostname)
      ? { ok: false, reason: `address "${hostname}" is private/loopback/metadata` }
      : { ok: true, addresses: [hostname] };
  }
  let addresses: string[];
  try {
    addresses = await resolve(hostname);
  } catch (err) {
    return {
      ok: false,
      reason: `could not resolve host "${hostname}" (${err instanceof Error ? err.message : String(err)})`,
    };
  }
  if (addresses.length === 0) {
    return { ok: false, reason: `host "${hostname}" resolved to no addresses` };
  }
  const blocked = addresses.find((address) => isBlockedAddress(address));
  return blocked !== undefined
    ? { ok: false, reason: `host "${hostname}" resolves to a private/loopback/metadata address (${blocked})` }
    : { ok: true, addresses };
}
