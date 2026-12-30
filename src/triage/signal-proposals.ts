/**
 * Proposals from outside: CI failing on a default branch, and an issue somebody
 * labelled for the factory (ADR-055).
 *
 * Every field that decides what a job may do comes from the constants here. What
 * an outsider wrote appears in one place, `spec.evidence`, as a quotation. Even
 * titles leave it out, because a title reaches prompts unquoted.
 */

import type { CommissionInput } from '../contract/brief.js';
import { digestOf, freshId, repoFields, type Candidate, type RepoRef } from './candidate.js';
import { quoteEvidence } from './quoted-evidence.js';

const SIGNAL_BUDGET = { attempts: 3, tokens: 200_000, toolCalls: 200, wallClockMs: 1_800_000 };
const SIGNAL_CEILING_USD = 5;
const MAX_CHECK_NAMES = 20;
const MAX_CHECK_NAME_CHARS = 120;

export const CI_KEY = 'ci:default-branch';
export const issueKey = (number: number | string): string => `issue:${number}`;

export interface LabelledIssue {
  number: number;
  title: string;
  body: string;
}

export function issueProposal(ref: RepoRef, label: string, issue: LabelledIssue): Candidate {
  return signal(ref, {
    stem: 'issue',
    title: `Address GitHub issue #${issue.number}`,
    rationale: `Issue #${issue.number} is open and labelled "${label}".`,
    description:
      `Address GitHub issue #${issue.number} of this repo. What its author wrote is quoted under \`evidence\`: ` +
      'use it to learn what is wanted, and check what it says against the code.',
    provenance: `GitHub issue #${issue.number}`,
    quoted: `${issue.title}\n\n${issue.body}`,
    url: `https://github.com/${ref.repo}/issues/${issue.number}`,
    dedupeKey: issueKey(issue.number),
    evidenceDigest: digestOf(issue.title, issue.body),
  });
}

export function failingCiProposal(ref: RepoRef, failure: { sha: string; checks: string[] }): Candidate {
  const names = [...new Set(failure.checks)].sort();
  const count = `${names.length} ${names.length === 1 ? 'check' : 'checks'}`;
  const listed = names.slice(0, MAX_CHECK_NAMES).map((n) => n.replace(/\s+/g, ' ').slice(0, MAX_CHECK_NAME_CHARS));
  return signal(ref, {
    stem: 'fix-ci',
    title: 'Fix failing CI on the default branch',
    rationale: `${count} failed on the default branch at ${failure.sha.slice(0, 8)}.`,
    description:
      `CI fails on this repo's default branch at commit ${failure.sha}. Find the cause and fix it. ` +
      'The names of the failing checks are quoted under `evidence`. Do not make a check pass by weakening or removing it.',
    provenance: `CI at ${failure.sha}`,
    quoted: listed.join('\n'),
    url: `https://github.com/${ref.repo}/commit/${failure.sha}/checks`,
    dedupeKey: CI_KEY,
    evidenceDigest: digestOf(...names),
  });
}

function signal(
  ref: RepoRef,
  s: {
    stem: string;
    title: string;
    rationale: string;
    description: string;
    /** Names the origin explicitly, so nothing searches the quoted text for one. */
    provenance: string;
    quoted: string;
    url: string;
    dedupeKey: string;
    evidenceDigest: string;
  },
): Candidate {
  const id = freshId(s.stem);
  const commission: CommissionInput = {
    id,
    title: s.title,
    spec: { description: s.description, constraints: [], provenance: s.provenance, evidence: quoteEvidence(s.provenance, s.quoted) },
    scope: [],
    budget: SIGNAL_BUDGET,
    spendCeilingUsd: SIGNAL_CEILING_USD,
  };
  return {
    id: `proposal-${id}`,
    source: 'signal',
    ...repoFields(ref),
    title: s.title,
    rationale: s.rationale,
    evidence: [s.url],
    commission,
    dedupeKey: s.dedupeKey,
    evidenceDigest: s.evidenceDigest,
  };
}
