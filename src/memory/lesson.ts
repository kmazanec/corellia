/**
 * What a lesson is: one claim plus the evidence for it, small enough to inject
 * into another goal's prompt. A report carries lessons as text, so this module
 * also owns the one written form and the checks every lesson passes before it
 * leaves the leaf that stated it.
 */

import { PROCESS_REFERENCE_PATTERNS } from '../library/checks.js';
import { scanForSecretValue } from '../library/knowledge-checks.js';
import { ALWAYS_DANGEROUS_PATTERNS } from '../engine/process-clean.js';
import { claimTerms } from './terms.js';

export const MAX_CLAIM_CHARS = 240;
export const MAX_EVIDENCE_CHARS = 240;

export interface Lesson {
  claim: string;
  evidence: string;
}

const EVIDENCE_OPEN = ' (evidence: ';

/** The single line a lesson is stored and injected as. */
export function formatLesson(lesson: Lesson): string {
  return `${lesson.claim}${EVIDENCE_OPEN}${lesson.evidence})`;
}

/** Read a memory's content back into claim and evidence; text with no evidence is all claim. */
export function parseLesson(content: string): Lesson {
  const open = content.lastIndexOf(EVIDENCE_OPEN);
  if (open === -1 || !content.endsWith(')')) return { claim: content, evidence: '' };
  return { claim: content.slice(0, open), evidence: content.slice(open + EVIDENCE_OPEN.length, -1) };
}

/**
 * Normalise what a model stated into a lesson: one line each, and no leading
 * layer tag. Generality is decided by the curate family, so a leaf's text can
 * never route itself to the type or global layer.
 */
export function readLesson(raw: unknown): Lesson {
  const fields = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  return { claim: oneLine(fields['claim']).replace(/^(?:\[(?:type|global)\]\s*)+/i, ''), evidence: oneLine(fields['evidence']) };
}

/** Why a lesson may not be kept, or null when it may. */
export function lessonObjection(lesson: Lesson): string | null {
  if (claimTerms(lesson.claim).size < 2) return 'the claim says too little to be found again';
  if (lesson.evidence.length === 0) return 'evidence is missing: name what you saw that shows it';
  if (lesson.claim.length > MAX_CLAIM_CHARS) return `the claim is longer than ${MAX_CLAIM_CHARS} characters`;
  if (lesson.evidence.length > MAX_EVIDENCE_CHARS) return `the evidence is longer than ${MAX_EVIDENCE_CHARS} characters`;
  const text = formatLesson(lesson);
  const secret = scanForSecretValue(text);
  if (secret !== null) return `it contains a value shaped like a secret (${secret})`;
  if (namesFactoryProcess(text)) return 'it refers to factory process, not to the work';
  return null;
}

function namesFactoryProcess(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    ALWAYS_DANGEROUS_PATTERNS.some((pattern) => lower.includes(pattern)) ||
    PROCESS_REFERENCE_PATTERNS.some((pattern) => pattern.test(text))
  );
}

function oneLine(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}
