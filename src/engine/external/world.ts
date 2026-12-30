/**
 * One tree's dealings with the world outside its repo: the tools that reach out,
 * the record of what they brought back, and the use of that record. Opened with
 * the tree's sandbox and dropped with it; what must outlive the tree is in the
 * event log.
 */

import { normalize } from 'node:path';
import type { ChildPlan } from '../../contract/decision.js';
import type { ExternalEvidence, KnownFact, RetrievedPage } from '../../contract/external-evidence.js';
import type { AcquiredAsset } from '../../contract/external-fact.js';
import type { ExternalNeeds } from '../../contract/external-needs.js';
import type { EventStore } from '../../contract/events.js';
import type { Goal } from '../../contract/goal.js';
import type { Artifact } from '../../contract/report.js';
import type { ToolImpl } from '../../contract/tool.js';
import { knownAssets } from '../../eventlog/external-world.js';
import { declaredFacts } from '../../library/external-needs.js';
import { sealFact } from '../../library/fact-citation.js';
import type { WebFetchDeps } from '../guarded-fetch.js';
import { readPage, webTools } from '../web-tools.js';
import { FactLedger } from './fact-ledger.js';
import { factMemory, mostRecentFacts, needsMemory } from './memories.js';
import { fetchResourceTool } from './fetch-resource.js';
import { GROUND_FACT, withGroundingChildren } from './grounding-children.js';
import { hostAllowList } from './host-allow-list.js';

/** How a tree may reach outside. Everything is optional; the default allows no download. */
export interface ExternalConfig {
  /** What the commission declared. */
  needs?: ExternalNeeds;
  /** Hosts the operator lets every run download from. */
  operatorHosts?: readonly string[];
  /** How long a fact is relied on before its source is read again. */
  factFreshMs?: number;
  /** Injected transport and resolver for tests; omit for the real network. */
  web?: WebFetchDeps;
}

export interface ExternalWorld {
  /** The tools that reach outside. Grants decide which goal types may call them. */
  tools: ToolImpl[];
  /** What deterministic checks may consult. */
  evidence: ExternalEvidence;
  /** Put a verified `ground-fact` result on record. Any other goal is ignored. */
  recordFact(goal: Goal, artifact: Artifact): Promise<void>;
  /** The goal with the recorded facts it relies on added to its memories. */
  withFacts(goal: Goal): Promise<Goal>;
  /** A split with a lookup added for every declared fact that has no usable record. */
  withLookups(goal: Goal, children: ChildPlan[]): Promise<ChildPlan[]>;
}

/** Pages kept per lookup, so a citation can be checked against what was read. */
const MAX_PAGES_PER_GOAL = 24;

export function openExternalWorld(deps: {
  config: ExternalConfig | undefined;
  rootGoalId: string;
  store: EventStore;
  now: () => number;
  /** The worktree downloads are written to. Omit for a read-only tree, which gets no download tool. */
  worktreeRoot?: string;
}): ExternalWorld {
  const { store, now } = deps;
  const needs = deps.config?.needs ?? {};
  const web: WebFetchDeps = { ...deps.config?.web, now };
  const pages = new Map<string, RetrievedPage[]>();
  const ledger = new FactLedger({
    store,
    now,
    goalId: deps.rootGoalId,
    read: (url) => readPage(url, web),
    ...(deps.config?.factFreshMs !== undefined ? { freshMs: deps.config.factFreshMs } : {}),
  });

  let assets: Promise<Map<string, AcquiredAsset>> | undefined;

  const evidence: ExternalEvidence = {
    needs,
    pageRead: (goalId, url) => findPage(pages.get(goalId) ?? [], url),
    assetAt: async (path) => {
      assets ??= knownAssets(store);
      return (await assets).get(normalize(path)) ?? null;
    },
    factById: (id) => ledger.verified(id),
  };

  const tools = webTools({
    ...web,
    // Only a lookup's citation is ever checked, so only its pages are kept.
    onPage: (goal, page) => {
      if (goal.type !== GROUND_FACT) return;
      pages.set(goal.id, [page, ...(pages.get(goal.id) ?? [])].slice(0, MAX_PAGES_PER_GOAL));
    },
  });
  if (deps.worktreeRoot !== undefined) {
    tools.push(
      fetchResourceTool({
        root: deps.worktreeRoot,
        store,
        now,
        allowList: hostAllowList(needs, deps.config?.operatorHosts),
        commissionAssets: needs.assets ?? [],
        onAcquired: () => {
          assets = undefined;
        },
        web,
      }),
    );
  }

  return {
    tools,
    evidence,

    async recordFact(goal, artifact) {
      if (goal.type !== GROUND_FACT) return;
      const sealed = sealFact(goal, artifact, evidence);
      if (sealed.ok) await ledger.record(goal.id, sealed.fact);
      pages.delete(goal.id);
    },

    async withFacts(goal) {
      // A lookup reads its source, not what an earlier lookup made of it.
      if (goal.type === GROUND_FACT) return goal;
      const isRoot = goal.parentId === null;
      const relied = [...(needs.facts ?? []), ...declaredFacts(goal.spec)].map((fact) => fact.id);
      const facts = new Map<string, KnownFact>();
      for (const id of relied) {
        const known = await ledger.verified(id);
        if (known !== null) facts.set(id, known);
      }
      if (isRoot) {
        for (const known of mostRecentFacts(await ledger.all())) {
          if (!facts.has(known.fact.id)) facts.set(known.fact.id, known);
        }
      }
      const declared = isRoot ? needsMemory(needs) : null;
      const added = [...(declared === null ? [] : [declared]), ...[...facts.values()].map(factMemory)];
      return added.length === 0 ? goal : { ...goal, memories: [...goal.memories, ...added] };
    },

    withLookups: (goal, children) =>
      withGroundingChildren({
        children,
        treeFacts: goal.parentId === null ? needs.facts ?? [] : [],
        isUsable: async (id) => {
          const known = await ledger.verified(id);
          return known !== null && known.standing !== 'changed';
        },
      }),
  };
}

function findPage(pages: readonly RetrievedPage[], url: string): RetrievedPage | null {
  const wanted = withoutFragment(url);
  if (wanted === null) return null;
  return pages.find((page) => [page.url, page.finalUrl].some((u) => withoutFragment(u) === wanted)) ?? null;
}

function withoutFragment(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  parsed.hash = '';
  return parsed.href;
}
