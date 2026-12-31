/**
 * The hosts `fetch_resource` may download from: those the commission names,
 * those of the files it declares, and those the operator allows for every run.
 * Empty by default. No model output reaches this list.
 */

import type { ExternalNeeds } from '../../contract/external-needs.js';
import { bareHost } from '../web-security.js';

export interface HostAllowList {
  /** The allowed hosts, for display. */
  hosts: readonly string[];
  /** Why this URL may not be downloaded from, or null when it may. */
  refuse(url: URL): string | null;
}

export function hostAllowList(
  commission: Pick<ExternalNeeds, 'hosts' | 'assets'>,
  operatorHosts: readonly string[] = [],
): HostAllowList {
  const hosts = new Set([
    ...operatorHosts.map(normalizeEntry),
    ...(commission.hosts ?? []).map(normalizeEntry),
    ...(commission.assets ?? []).map((asset) => hostKey(new URL(asset.url))),
  ]);
  return {
    hosts: [...hosts].sort(),
    refuse(url) {
      if (hosts.size === 0) {
        return (
          'no download host is allowed in this run. The commission allows hosts with external.hosts, or by ' +
          'declaring the file in external.assets; the operator allows them for every run with ' +
          'CORELLIA_ASSET_HOSTS. Do not substitute a file from elsewhere: raise a blocker naming the file and its host'
        );
      }
      const host = hostKey(url);
      return hosts.has(host)
        ? null
        : `host "${host}" is not allowed in this run (allowed: ${[...hosts].sort().join(', ')}). ` +
            'If the file has to come from there, raise a blocker naming the host';
    },
  };
}

/** `host` for the default https port, `host:port` for any other. */
function hostKey(url: URL): string {
  return url.port === '' ? bareHost(url) : `${bareHost(url)}:${url.port}`;
}

function normalizeEntry(entry: string): string {
  return entry.trim().toLowerCase().replace(/:443$/, '');
}
