/** The rows of the form that say what a job needs from outside the repo, and the needs they add up to. */

import type { CommissionRequest } from '../api/commands';

type ExternalNeeds = NonNullable<CommissionRequest['external']>;

export interface FileRow {
  key: number;
  url: string;
  path: string;
  sha256: string;
}

export interface FactRow {
  key: number;
  id: string;
  question: string;
  sources: string;
}

export interface OutsideDraft {
  files: FileRow[];
  facts: FactRow[];
  hosts: string;
}

export const NOTHING_OUTSIDE: OutsideDraft = { files: [], facts: [], hosts: '' };

/**
 * What the commission sends, or undefined when every field is blank. A row left
 * wholly blank is dropped; one filled in halfway is sent as it is, so that the
 * factory says what is missing.
 */
export function externalNeeds({ files, facts, hosts }: OutsideDraft): ExternalNeeds | undefined {
  const assets = files
    .map((row) => ({ url: row.url.trim(), path: row.path.trim(), sha256: row.sha256.trim() }))
    .filter((file) => file.url || file.path || file.sha256)
    .map(({ sha256, ...file }) => (sha256 ? { ...file, sha256 } : file));
  const asked = facts
    .map((row) => ({ id: row.id.trim(), question: row.question.trim(), sources: words(row.sources) }))
    .filter((fact) => fact.id || fact.question || fact.sources.length > 0)
    .map(({ sources, ...fact }) => (sources.length > 0 ? { ...fact, sources } : fact));
  const named = words(hosts);
  if (assets.length + asked.length + named.length === 0) return undefined;
  return { ...(named.length > 0 ? { hosts: named } : {}), ...(assets.length > 0 ? { assets } : {}), ...(asked.length > 0 ? { facts: asked } : {}) };
}

const ROW_NAMES: Record<string, string> = { hosts: 'Host', assets: 'File', facts: 'Fact' };

/** A refusal in the form's own terms: it numbers its rows from one and calls an asset a file. */
export function inFormTerms(refusal: string): string {
  return refusal.replace(/^external\.(hosts|assets|facts)\[(\d+)\] /, (_, list: string, index: string) => `${ROW_NAMES[list]} ${Number(index) + 1}: `);
}

/** The parts of `text` between spaces, commas, and line breaks. */
export function words(text: string): string[] {
  return text.split(/[\s,]+/).filter(Boolean);
}
