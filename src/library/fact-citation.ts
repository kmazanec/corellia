/**
 * Citation checking for `ground-fact`. The model proposes a value, a URL and a
 * quoted passage; the factory decides whether that citation is real by looking
 * at the page it fetched itself, and stamps the digest and time of that page. No
 * digest a model writes is ever used.
 *
 * What this proves: the passage is on that page, and the passage states the
 * value. What it cannot prove: that the page is right, or that the passage
 * answers the question that was asked. The judge reads for that.
 */

import type { DeterministicCheck } from '../contract/goal-type.js';
import type { ExternalEvidence, RetrievedPage } from '../contract/external-evidence.js';
import type { ExternalFact } from '../contract/external-fact.js';
import type { Goal } from '../contract/goal.js';
import type { Artifact } from '../contract/report.js';
import { passageAppears, statesValue } from './cited-values.js';
import { factProblem } from './external-needs.js';
import { extractArtifactPayload } from './knowledge-checks.js';
import { structuredSpecInput } from './input-contracts.js';
import { urlCredential } from './url-credentials.js';

/** The longest passage, or claim, that still makes one statement. */
export const MAX_EXCERPT_CHARS = 600;

/** The structured output of a `ground-fact` leaf: the fact without its digest and time. */
export const FACT_DRAFT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    claim: { type: 'string' },
    value: { type: 'string' },
    source: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        excerpt: { type: 'string' },
      },
      required: ['url', 'excerpt'],
      additionalProperties: false,
    },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
  },
  required: ['id', 'claim', 'value', 'source', 'confidence'],
  additionalProperties: false,
};

/** The input of a `ground-fact` goal: a declared fact. */
export const GROUND_FACT_SPEC_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    question: { type: 'string' },
    sources: { type: 'array', items: { type: 'string' } },
  },
  required: ['id', 'question'],
  additionalProperties: true,
};

/** Input contract for `ground-fact`: which fact, and the question it answers. */
export function groundFactInput(spec: unknown): string | null {
  const structured = structuredSpecInput(spec);
  if (structured !== null) return structured;
  const problem = factProblem(spec);
  return problem === null ? null : `ground-fact spec ${problem}`;
}

export type SealedFact = { ok: true; fact: ExternalFact } | { ok: false; detail: string };

/**
 * Verify a drafted fact against the pages this goal fetched and stamp it with
 * the digest and time of the page it cites.
 */
export function sealFact(
  goal: Goal,
  artifact: Artifact | null,
  evidence: Pick<ExternalEvidence, 'pageRead'> | undefined,
): SealedFact {
  const draft = parseDraft(artifact);
  if (typeof draft === 'string') return { ok: false, detail: draft };

  const wantedId = (goal.spec as { id?: unknown } | null)?.id;
  if (draft.id !== wantedId) {
    return { ok: false, detail: `the fact's id is "${draft.id}" but this goal answers "${String(wantedId)}"` };
  }
  if (evidence === undefined) {
    return { ok: false, detail: 'no record of fetched pages exists in this run, so the citation cannot be checked' };
  }
  const page = evidence.pageRead(goal.id, draft.source.url);
  if (page === null) {
    return { ok: false, detail: 'the cited url was not fetched by this goal; web_fetch it and quote what it says' };
  }
  const problem = citationProblem(draft, page);
  if (problem !== null) return { ok: false, detail: problem };
  const url = citableUrl(page);
  if (url === null) {
    return { ok: false, detail: 'the cited url carries a credential in its query; cite a page that is public without one' };
  }
  return {
    ok: true,
    fact: {
      id: draft.id,
      claim: draft.claim,
      value: draft.value,
      source: { url, sha256: page.sha256, retrievedAt: page.retrievedAt, excerpt: draft.source.excerpt },
      confidence: draft.confidence,
    },
  };
}

/** The deterministic gate of `ground-fact`. */
export const factCitationVerified: DeterministicCheck = {
  name: 'fact:citation-verified',
  async run(goal, artifact, ctx) {
    const sealed = sealFact(goal, artifact, ctx?.external);
    return sealed.ok
      ? { ok: true, detail: `"${sealed.fact.value}" is stated in the cited passage, and the passage is on the fetched page.` }
      : { ok: false, detail: `The fact is not verified: ${sealed.detail}.` };
  },
};

type FactDraft = Omit<ExternalFact, 'source'> & { source: { url: string; excerpt: string } };

function citationProblem(draft: FactDraft, page: RetrievedPage): string | null {
  const { excerpt } = draft.source;
  if (excerpt.length > MAX_EXCERPT_CHARS) {
    return `the excerpt is longer than ${MAX_EXCERPT_CHARS} characters; quote only the sentence or table row that states the value`;
  }
  if (draft.claim.length > MAX_EXCERPT_CHARS) return 'the claim is not one sentence; state only the value and its conditions';
  if (!passageAppears(page.text, excerpt)) {
    return 'the excerpt does not appear on the fetched page; copy the passage exactly as the page has it';
  }
  if (!statesValue(excerpt, draft.value)) {
    return `the excerpt does not state the value "${draft.value}"; quote the passage that does, and give the value as it is written there`;
  }
  if (!/\p{L}{3,}/u.test(excerpt.split(draft.value).join(' '))) {
    return 'the excerpt is only the value; quote enough around it to show what the value is';
  }
  return null;
}

/** The page's own URL if it can be recorded, else the one that was asked for, else null. */
function citableUrl(page: RetrievedPage): string | null {
  return [page.finalUrl, page.url].find((url) => urlCredential(new URL(url)) === null) ?? null;
}

function parseDraft(artifact: Artifact | null): FactDraft | string {
  const payload = artifact === null ? null : extractArtifactPayload(artifact);
  if (payload === null || payload.length === 0) return 'no fact was produced';
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return 'the artifact is not valid JSON';
  }
  return isDraft(value)
    ? value
    : 'the artifact must have non-empty id, claim and value, a source with url and excerpt, and a confidence of low, medium or high';
}

function isDraft(value: unknown): value is FactDraft {
  if (typeof value !== 'object' || value === null) return false;
  const { id, claim, value: stated, source, confidence } = value as Record<string, unknown>;
  if (typeof source !== 'object' || source === null) return false;
  const { url, excerpt } = source as Record<string, unknown>;
  return (
    [id, claim, stated, url, excerpt].every((field) => typeof field === 'string' && field.trim().length > 0) &&
    (confidence === 'low' || confidence === 'medium' || confidence === 'high')
  );
}
