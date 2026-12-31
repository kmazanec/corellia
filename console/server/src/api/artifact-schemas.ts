/**
 * What a job produced, on the wire. The strings are model output and repo text:
 * plain text to show as text, never markup, and a URL among them is only what
 * the log says, to be checked before it is made a link.
 */

import { z } from '@hono/zod-openapi';

import type { CappedList as CappedListShape, CappedText as CappedTextShape } from '../read-model/artifacts/capped.js';
import type { FileDiffText } from '../read-model/artifacts/diffs.js';
import type { JobArtifacts as JobArtifactsShape } from '../read-model/artifacts/job-artifacts.js';
import { GoalState } from './schemas.js';

const listOf = <T>(item: z.ZodType<T>): z.ZodType<CappedListShape<T>> =>
  z.object({ items: z.array(item), total: z.number().int().openapi({ description: 'How many there are, when more than were sent' }) });

const Outline = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), bytes: z.number().int() }),
  z.object({ kind: z.literal('files'), files: listOf(z.object({ path: z.string(), bytes: z.number().int() })) }),
  z.object({ kind: z.literal('none'), reason: z.string().nullable() }),
]);

const Emission = z.object({
  goalId: z.string(),
  goalType: z.string(),
  title: z.string(),
  state: GoalState,
  emittedAt: z.number().int(),
  artifact: Outline,
  proof: z.array(z.string()),
  blockers: z.array(z.string()),
  findings: z.array(z.string()),
  lessons: z.array(z.string()),
  learned: z.string(),
});

const Branch = z.object({
  name: z.string(),
  state: z.enum(['open', 'collected', 'kept']).openapi({ description: "`kept`: the work stopped and its files stay on the worker's disk" }),
  reason: z.string().nullable(),
  commits: listOf(z.string()),
  pushed: z.boolean(),
  pullRequests: z.array(z.string()),
});

const ChangedFile = z.object({
  path: z.string(),
  from: z.string().nullable().openapi({ description: 'Where the file was before a rename' }),
  change: z.object({ status: z.enum(['added', 'modified', 'deleted', 'renamed']), additions: z.number().int(), deletions: z.number().int() }).nullable(),
  inScope: z.boolean(),
  goalId: z.string().nullable().openapi({ description: "The goal whose artifact holds the file's content" }),
  diff: z
    .enum(['whole', 'cut', 'binary', 'credential-file', 'file-too-large', 'record-full', 'unreadable'])
    .nullable()
    .openapi({ description: '`whole` or `cut`: its changed lines can be read. Otherwise why they cannot, or null when the job recorded none' }),
});

const Changes = z.object({
  files: listOf(ChangedFile),
  contracts: z.array(z.string()),
  tests: z.object({ casesAdded: z.number().int(), casesRemoved: z.number().int(), removedCases: z.array(z.string()) }).nullable(),
});

const AcceptanceSheet = z.object({
  goalId: z.string(),
  title: z.string(),
  criteria: listOf(
    z.object({
      id: z.string(),
      claim: z.string(),
      check: z.string().nullable(),
      result: z.enum(['met', 'unmet', 'not-run', 'overruled']).openapi({ description: '`overruled`: a pull request was delivered against it, and its reviewer has since asked to undo it' }),
      amended: z.object({ from: z.string(), to: z.string(), evidence: z.string() }).nullable(),
    }),
  ),
  round: z
    .object({
      number: z.number().int(),
      outcome: z.string(),
      passing: z.number().int(),
      total: z.number().int(),
      passingUnlisted: z.number().int().openapi({ description: "Passing checks the commission requires, which are not on the author's list" }),
      judge: z.object({ pass: z.boolean(), findings: z.array(z.string()) }),
    })
    .nullable(),
});

const KnowledgeEntry = z.object({
  category: z.string(),
  freshness: z.enum(['fresh', 'stale-validated', 'invalid']),
  origin: z.enum(['written', 'read']),
  sha: z.string(),
  written: z.object({ confidence: z.string(), status: z.string(), summary: z.string(), pointers: z.array(z.string()) }).nullable(),
});

const Region = z.object({
  region: z.string(),
  sha: z.string(),
  facts: listOf(z.object({ claim: z.string(), confidence: z.string(), anchors: z.array(z.string()) })),
});

const Lookups = z.object({
  facts: listOf(
    z.object({
      id: z.string(),
      claim: z.string(),
      value: z.string(),
      url: z.string(),
      excerpt: z.string(),
      confidence: z.string(),
      standing: z.enum(['current', 'stale', 'unreachable', 'changed']),
      retrievedAt: z.number(),
      confirmedAt: z.number(),
    }),
  ),
  rechecked: listOf(z.object({ id: z.string(), outcome: z.string(), detail: z.string() })),
  downloads: listOf(z.object({ path: z.string(), url: z.string(), sha256: z.string(), bytes: z.number(), contentType: z.string() })),
});

export const JobArtifacts: z.ZodType<JobArtifactsShape> = z
  .object({
    branches: listOf(Branch),
    changes: Changes.nullable(),
    acceptance: listOf(AcceptanceSheet),
    emissions: listOf(Emission),
    knowledge: z.object({ artifacts: listOf(KnowledgeEntry), regions: listOf(Region) }),
    lookups: Lookups,
  })
  .openapi('JobArtifacts');

export const ArtifactBody: z.ZodType<CappedTextShape> = z
  .object({ text: z.string(), bytes: z.number().int().openapi({ description: 'Size of the whole body' }), truncated: z.boolean() })
  .openapi('ArtifactBody');

export const FileDiff: z.ZodType<FileDiffText> = z
  .object({
    patch: z.string().openapi({ description: 'The hunks of a unified diff, without file headers. A line that may hold a credential says so in place of its text' }),
    cut: z.boolean().openapi({ description: '`patch` stops before the end of the change' }),
  })
  .openapi('FileDiff');
