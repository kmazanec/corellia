/**
 * Proposals from inside: what a finished tree noticed and was not asked to fix
 * (DESIGN.md "Admission").
 *
 * Two places hold such findings. A root's report carries what its goals sent up,
 * mixed with the engine's own notes about how the run went. A passing verdict
 * carries advisory findings: the work was good enough, and the judge still saw
 * something. A tree that ended with blockers is left out, because its findings
 * say why it failed and that is the improvement loop's to handle (ADR-027).
 */

import type { FactoryEvent } from '../contract/events.js';
import type { Finding } from '../contract/verdict.js';
import { digestOf, freshId, repoFields, type Candidate, type RepoRef } from './candidate.js';
import { quoteEvidence } from './quoted-evidence.js';

/** One tree may not fill a person's queue: its most severe findings speak for it. */
export const MAX_FINDINGS_PER_JOB = 5;

const FINDING_BUDGET = { attempts: 3, tokens: 200_000, toolCalls: 200, wallClockMs: 1_800_000 };
const FINDING_CEILING_USD = 5;
const MAX_FINDING_CHARS = 1_500;

/** How the engine's notes about a run begin. They describe the run, not the repo. */
const ENGINE_NOTES = [
  'alternative considered (',
  'Proceeded on a structural floor',
  'Proceeded on a degraded dependency',
  'Integration eval ',
  'comprehend-merge ',
];

/** Judges of a plan, whose findings are about a split that has already run. */
const PLAN_JUDGES = new Set(['judge-split', 'split-structure']);

/** The findings worth proposing from one job's events, most severe first. */
export function proposableFindings(jobId: string, events: readonly FactoryEvent[]): string[] {
  const outcome = events.filter((e) => e.type === 'emitted' && e.goalId === jobId).at(-1);
  if (outcome?.type !== 'emitted' || outcome.report.blockers.length > 0) return [];
  const reported = outcome.report.findings.filter((f) => !ENGINE_NOTES.some((note) => f.startsWith(note)));
  const advisory = events.flatMap((e) => (e.type === 'judge-verdict' && e.verdict.pass && !PLAN_JUDGES.has(e.judgeType) ? e.verdict.findings : []));
  const ranked = [...advisory.filter(isSevere('high')), ...advisory.filter(isSevere('medium'))].map(sentence);
  const texts = [...reported, ...ranked].map((t) => t.trim()).filter((t) => t !== '');
  return [...new Set(texts)].slice(0, MAX_FINDINGS_PER_JOB);
}

export function findingProposal(ref: RepoRef, job: { id: string; title: string }, finding: string): Candidate {
  const id = freshId('finding');
  const key = digestOf(finding.toLowerCase().replace(/\s+/g, ' '));
  const title = 'Follow up on a finding';
  return {
    id: `proposal-${id}`,
    source: 'finding',
    ...repoFields(ref),
    title: `${title} from “${job.title.slice(0, 80)}”`,
    rationale: 'A finished job noticed this and it was outside what the job was asked to do.',
    evidence: [job.id],
    commission: {
      id,
      title,
      spec: {
        description:
          'An earlier run in this repo reported the finding quoted under `evidence`. Check whether it still holds. ' +
          'If it does, fix it; if it does not, say why and change nothing.',
        constraints: [],
        provenance: `finding of ${job.id}`,
        evidence: quoteEvidence(`finding of ${job.id}`, finding, MAX_FINDING_CHARS),
      },
      scope: [],
      budget: FINDING_BUDGET,
      spendCeilingUsd: FINDING_CEILING_USD,
    },
    dedupeKey: `finding:${key}`,
    evidenceDigest: key,
  };
}

const isSevere = (severity: Finding['severity']) => (f: Finding) => !f.gating && f.severity === severity;

function sentence({ title, prescription }: Finding): string {
  return prescription === undefined || prescription.trim() === '' ? title : `${title}: ${prescription}`;
}
