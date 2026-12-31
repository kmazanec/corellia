/**
 * What a job learned about the repo and looked up outside it, each with how far
 * it can still be relied on. Both are read from this job's own events, so a
 * standing is as of the last time this job checked.
 */

import {
  projectAssets,
  projectFacts,
  projectKnowledge,
  type ArtifactFreshness,
  type FactoryEvent,
  type FactStanding,
} from '../../factory.js';
import { capLine, capLines, capList, type CappedList } from './capped.js';
import { isKnowledge, isRegionFacts } from './payloads.js';

const MAX_ITEMS = 100;

export interface KnowledgeEntry {
  category: string;
  freshness: ArtifactFreshness;
  /** Whether this job wrote it, or read what an earlier job wrote. */
  origin: 'written' | 'read';
  sha: string;
  /** Null for one this job only read: the log of the job that wrote it has the rest. */
  written: { confidence: string; status: string; summary: string; pointers: string[] } | null;
}

export interface RegionEntry {
  region: string;
  sha: string;
  facts: CappedList<{ claim: string; confidence: string; anchors: string[] }>;
}

export interface Lookup {
  id: string;
  claim: string;
  value: string;
  /** Where it was read. A link is for whoever renders one to check. */
  url: string;
  excerpt: string;
  confidence: string;
  standing: FactStanding;
  retrievedAt: number;
  confirmedAt: number;
}

export interface Download {
  path: string;
  url: string;
  sha256: string;
  bytes: number;
  contentType: string;
}

export interface Lookups {
  facts: CappedList<Lookup>;
  /** Facts an earlier job recorded that this one checked again. */
  rechecked: CappedList<{ id: string; outcome: string; detail: string }>;
  downloads: CappedList<Download>;
}

export function knowledge(events: readonly FactoryEvent[]): { artifacts: CappedList<KnowledgeEntry>; regions: CappedList<RegionEntry> } {
  const readable = events.filter((e) => (e.type === 'knowledge-written' ? isKnowledge(e) : e.type === 'knowledge-facts-written' ? isRegionFacts(e) : e.type === 'knowledge-checked'));
  const view = projectKnowledge(readable);
  const written = [...view.artifacts.values()].map(({ artifact, freshness }): KnowledgeEntry => ({
    category: capLine(artifact.category),
    freshness,
    origin: 'written',
    sha: capLine(artifact.generatedAtSha),
    written: {
      confidence: capLine(artifact.confidence),
      status: capLine(artifact.status),
      summary: capLine(artifact.summary),
      pointers: capLines(artifact.pointers.map((p) => `${p.path}${p.line === undefined ? '' : `:${p.line}`} — ${p.note}`)),
    },
  }));
  return {
    artifacts: capList([...written, ...readFromEarlierJobs(readable, new Set(written.map((k) => k.category)))], MAX_ITEMS, (entry) => entry),
    regions: capList([...view.diveFacts.values()], MAX_ITEMS, (r) => ({
      region: capLine(r.region),
      sha: capLine(r.generatedAtSha),
      facts: capList(r.facts, MAX_ITEMS, (f) => ({ claim: capLine(f.claim), confidence: capLine(f.confidence), anchors: capLines(f.anchors.map((a) => `${a.path}:${a.line}`)) })),
    })),
  };
}

function readFromEarlierJobs(events: readonly FactoryEvent[], written: ReadonlySet<string>): KnowledgeEntry[] {
  const latest = new Map<string, KnowledgeEntry>();
  for (const e of events) {
    if (e.type !== 'knowledge-checked' || written.has(e.category)) continue;
    latest.set(e.category, { category: e.category, freshness: e.outcome, origin: 'read', sha: capLine(e.sha), written: null });
  }
  return [...latest.values()];
}

export function lookups(events: readonly FactoryEvent[], now: number): Lookups {
  const facts = projectFacts(events, now);
  const rechecks = new Map(events.flatMap((e) => (e.type === 'fact-checked' && !facts.has(e.factId) ? [[e.factId, e] as const] : [])));
  return {
    facts: capList([...facts.values()], MAX_ITEMS, ({ fact, standing, confirmedAt }) => ({
      id: capLine(fact.id),
      claim: capLine(fact.claim),
      value: capLine(fact.value),
      url: capLine(fact.source.url),
      excerpt: capLine(String(fact.source.excerpt ?? '')),
      confidence: capLine(String(fact.confidence ?? 'low')),
      standing,
      retrievedAt: fact.source.retrievedAt,
      confirmedAt,
    })),
    rechecked: capList([...rechecks.values()], MAX_ITEMS, (e) => ({ id: capLine(e.factId), outcome: e.outcome, detail: capLine(e.detail) })),
    downloads: capList([...projectAssets(events).values()], MAX_ITEMS, ({ path, url, sha256, bytes, contentType }) => ({
      path: capLine(path),
      url: capLine(url),
      sha256: capLine(sha256),
      bytes,
      contentType: capLine(contentType),
    })),
  };
}
