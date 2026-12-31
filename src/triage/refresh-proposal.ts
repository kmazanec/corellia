/** The proposal a merge makes: refresh the knowledge it put out of date (ADR-055). */

import type { CommissionInput } from '../contract/brief.js';
import { KNOWLEDGE_CATEGORIES, type KnowledgeCategory } from '../contract/knowledge.js';
import type { Proposal } from '../contract/proposal.js';
import { refreshCategories, type RefreshSpec } from '../library/knowledge-refresh.js';
import { freshId, repoFields, type Candidate, type RepoRef } from './candidate.js';

/** All of a repo's merges are about one thing: its knowledge being out of date. */
export const REFRESH_KEY = 'merge:knowledge';

const CEILING_USD_PER_CATEGORY = 1;
/** What each category's child inherits; the tree as a whole is bounded by its ceiling and wall clock. */
const REFRESH_BUDGET = { attempts: 3, tokens: 200_000, toolCalls: 100, wallClockMs: 1_800_000 };
const MAX_EVIDENCE = 10;

export function refreshProposal(ref: RepoRef, merge: { sha: string; categories: KnowledgeCategory[]; url: string }): Candidate {
  const id = freshId('refresh-knowledge');
  return {
    id: `proposal-${id}`,
    source: 'signal',
    ...repoFields(ref),
    jobKind: 'maintenance',
    dedupeKey: REFRESH_KEY,
    evidenceDigest: merge.sha,
    evidence: [merge.url],
    ...describeRefresh(id, merge.categories),
  };
}

export function isRefresh(proposal: Proposal): boolean {
  return proposal.commission.rootType === 'map-repo';
}

/** One refresh that covers what `open` and `next` cover, resting on both. */
export function joinRefreshes(open: Proposal, next: Candidate): Candidate {
  const wanted = [...refreshCategories(open.commission.spec), ...refreshCategories(next.commission.spec)];
  return {
    ...next,
    ...describeRefresh(next.commission.id, KNOWLEDGE_CATEGORIES.filter((c) => wanted.includes(c))),
    evidence: [...open.evidence, ...next.evidence].slice(-MAX_EVIDENCE),
  };
}

/** Whether `later`'s categories are all ones `queued` will learn again anyway. */
export function refreshCovers(queued: Proposal, later: Proposal): boolean {
  const covered = refreshCategories(queued.commission.spec);
  return refreshCategories(later.commission.spec).every((c) => covered.includes(c));
}

function describeRefresh(id: string, categories: KnowledgeCategory[]): Pick<Proposal, 'title' | 'rationale' | 'commission'> {
  const list = categories.join(', ');
  const spec: RefreshSpec = { categories, reason: 'Merged changes touched what this knowledge describes.' };
  const commission: CommissionInput = {
    id,
    title: `Refresh what the factory knows about this repo: ${list}`,
    rootType: 'map-repo',
    spec,
    // A refresh writes nothing, so it owns no paths in particular.
    scope: [],
    budget: REFRESH_BUDGET,
    spendCeilingUsd: CEILING_USD_PER_CATEGORY * categories.length,
  };
  return {
    title: `Refresh repo knowledge: ${list}`,
    rationale: `Merges to the default branch touched what the recorded ${list} knowledge describes.`,
    commission,
  };
}
