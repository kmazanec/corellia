/**
 * The shapes read out of event payloads. The log's own parser checks an event's
 * members one level deep; what lies below them is checked here, and a part that
 * does not fit reads as absent, so one odd event cannot take the page down.
 */

import { z } from 'zod';

import type { FactoryEvent } from '../../factory.js';

const strings = z.array(z.string()).catch([]);

const Artifact = z.object({
  kind: z.enum(['files', 'text']),
  files: z.array(z.object({ path: z.string(), content: z.string() })).catch([]),
  text: z.string().catch(''),
  emptyDiagnosis: z.object({ reason: z.string() }).nullable().catch(null),
});

const Report = z.object({
  artifact: Artifact.nullable().catch(null),
  proof: strings,
  lessons: strings,
  blockers: strings,
  findings: strings,
  learned: z.string().catch(''),
});

const Criterion = z.object({
  id: z.string(),
  claim: z.string().catch(''),
  check: z.union([
    z.object({ script: z.string() }),
    z.object({ capture: z.string() }),
    z.object({ file: z.string(), anchor: z.string().optional() }),
  ]),
});

const Verdict = z.object({
  pass: z.boolean().catch(false),
  findings: z.array(z.object({ title: z.string() })).catch([]),
});

const Knowledge = z.object({
  repoRoot: z.string(),
  category: z.string(),
  generatedAtSha: z.string(),
  confidence: z.string(),
  status: z.string(),
  summary: z.string(),
  pointers: z.array(z.object({ path: z.string(), line: z.number().optional(), note: z.string() })),
});

const RegionFacts = z.object({
  repoRoot: z.string(),
  region: z.string(),
  generatedAtSha: z.string(),
  facts: z.array(z.object({ claim: z.string(), confidence: z.string(), anchors: z.array(z.object({ path: z.string(), line: z.number() })) })),
});

const ReviewFile = z.object({ path: z.string(), status: z.enum(['added', 'modified', 'deleted', 'renamed']), additions: z.number(), deletions: z.number(), inScope: z.boolean() });
const ReviewFiles = z.array(ReviewFile);
const FileDiff = ReviewFile.extend({
  from: z.string().optional().catch(undefined),
  patch: z.string().optional().catch(undefined),
  cut: z.boolean().optional().catch(undefined),
  omitted: z.enum(['binary', 'credential-file', 'file-too-large', 'record-full', 'unreadable']).optional().catch(undefined),
});
const TestDelta = z.object({ casesAdded: z.number(), casesRemoved: z.number(), removedCases: z.array(z.object({ path: z.string(), name: z.string() })).catch([]) });

export type ReportPayload = z.infer<typeof Report>;
export type ArtifactPayload = z.infer<typeof Artifact>;
export type CriterionPayload = z.infer<typeof Criterion>;
export type FileDiffPayload = z.infer<typeof FileDiff>;

type Of<T extends FactoryEvent['type']> = Extract<FactoryEvent, { type: T }>;

const NOTHING: ReportPayload = { artifact: null, proof: [], lessons: [], blockers: [], findings: [], learned: '' };

export const reportOf = (e: Of<'emitted'>): ReportPayload => Report.safeParse(e.report).data ?? NOTHING;
export const criteriaOf = (values: readonly unknown[]): CriterionPayload[] => values.flatMap((v) => Criterion.safeParse(v).data ?? []);
export const verdictOf = (value: unknown): { pass: boolean; findings: string[] } => {
  const { pass, findings } = Verdict.safeParse(value).data ?? { pass: false, findings: [] };
  return { pass, findings: findings.map((f) => f.title) };
};
export const isKnowledge = (e: Of<'knowledge-written'>): boolean => Knowledge.safeParse(e.artifact).success;
export const isRegionFacts = (e: Of<'knowledge-facts-written'>): boolean => RegionFacts.safeParse(e.facts).success;
export const reviewOf = (e: Of<'review-manifest'>) => ({
  files: ReviewFiles.safeParse(e.manifest.files).data ?? [],
  scopeConforms: e.manifest.scopeConforms,
  contracts: e.manifest.contracts,
  tests: TestDelta.safeParse(e.manifest.tests).data ?? null,
});
export const diffOf = (e: Of<'diff-recorded'>): FileDiffPayload[] => e.diff.files.flatMap((file) => FileDiff.safeParse(file).data ?? []);
