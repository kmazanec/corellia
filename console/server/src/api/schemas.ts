/**
 * The control plane's API shapes, declared once as Zod schemas. Each schema is
 * the route's validator, its OpenAPI component, and (through `hc`) the web
 * client's type (ADR-050).
 */

import { z } from '@hono/zod-openapi';

import { externalNeedsProblem } from '../factory.js';
import type { JobWait as JobWaitShape } from '../read-model/job-wait.js';
import { ID_MAX, LINE_MAX, LIST_MAX, PATH_MAX, TEXT_MAX, URL_MAX } from './limits.js';

/** What looks something up in the database: anything but the one character Postgres has no place for. */
const NAME = /^[^\0]+$/;

export const GoalState = z
  .enum(['done', 'failed', 'blocked', 'parked', 'running'])
  .openapi('GoalState');

export const JobStatus = z
  .enum(['queued', 'running', 'parked', 'done', 'failed', 'blocked', 'interrupted', 'cancelled'])
  .openapi('JobStatus');

export const JobBrief = z
  .object({ question: z.string(), options: z.array(z.string()), deadline: z.number().int() })
  .openapi('JobBrief');

export const JobWait: z.ZodType<JobWaitShape> = z
  .object({
    reason: z.enum(['repo-not-ready', 'no-worker', 'waiting-on-product', 'envelope-empty', 'spend-cap', 'scope-busy', 'deferred', 'next-free-worker']),
    explanation: z.string().openapi({ description: 'What it is waiting for, in plain words' }),
    remedy: z.string().openapi({ description: 'Who can move it along, or that nobody needs to' }),
  })
  .openapi('JobWait');

export const JobQueueView = z
  .object({
    repo: z.string(),
    repoId: z.string().nullable().openapi({ description: "GitHub's id for the repo, which it keeps when it is renamed; null when the factory was not told it" }),
    orgId: z.string().nullable().openapi({ description: "The org the job belongs to; null for the operator's own jobs" }),
    commissionedBy: z.string().nullable().openapi({ description: 'The GitHub login that commissioned it' }),
    workerId: z.string().nullable(),
    affinityWorkerId: z.string().nullable(),
    attempts: z.number().int(),
    brief: JobBrief.nullable(),
    answer: z.string().nullable(),
    detail: z.string().nullable(),
    waiting: JobWait.nullable().openapi({ description: 'Why a queued job has not started; null in any other state' }),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
  .openapi('JobQueueView');

export const JobView = z
  .object({
    jobId: z.string(),
    title: z.string(),
    goalType: z.string(),
    status: JobStatus,
    startedAt: z.number().int().openapi({ description: 'ms since epoch' }),
    lastEventAt: z.number().int(),
    endedAt: z.number().int().nullable(),
    eventCount: z.number().int(),
    goalCount: z.number().int(),
    costUsd: z.number().nullable(),
    lastSeq: z.number().int().openapi({ description: 'Newest event seq in this job; 0 before its first event' }),
    queue: JobQueueView.nullable().openapi({ description: 'The queue row, when the job came through the queue' }),
  })
  .openapi('Job');

export const WorkerView = z
  .object({
    id: z.string(),
    repos: z.array(z.string()),
    host: z.string(),
    startedAt: z.number().int(),
    lastSeenAt: z.number().int(),
    currentJobId: z.string().nullable(),
    alive: z.boolean().openapi({ description: 'Seen within the staleness window' }),
  })
  .openapi('Worker');

export const RepoPermission = z.enum(['read', 'write', 'admin']).openapi('RepoPermission');

export const RepoStatus = z
  .enum(['pending', 'ready', 'error', 'disabled', 'revoked'])
  .openapi('RepoStatus', { description: 'Only a `ready` repo takes commissions' });

export const RepoView = z
  .object({
    repo: z.string(),
    workers: z.number().int(),
    alive: z.number().int(),
    busy: z.number().int(),
    permission: RepoPermission.optional().openapi({
      description: "The signed-in user's own GitHub permission; commissioning needs write. Absent for the operator token",
    }),
    registration: z
      .object({
        orgId: z.string().openapi({ description: "The org that enabled it, whose model key its jobs spend" }),
        status: RepoStatus,
        defaultBranch: z.string(),
        ceilingUsd: z.number().nullable(),
      })
      .optional()
      .openapi({ description: 'How the repo stands in the registry. Absent when it was never enabled and a worker is only pinned to it' }),
  })
  .openapi('Repo');

export const Budget = z
  .object({
    attempts: z.number().int().positive().max(100),
    tokens: z.number().int().positive().max(1_000_000_000),
    toolCalls: z.number().int().positive().max(1_000_000),
    wallClockMs: z.number().int().positive().max(30 * 24 * 60 * 60_000),
  })
  .openapi('Budget');

/** What the product needs from outside the repo. The members give the document its shape; {@link CommissionRequest} holds them to the factory's rule. */
export const ExternalNeeds = z
  .looseObject({
    hosts: z.array(z.string().max(300)).max(LIST_MAX).optional().openapi({ description: 'Exact host names files may be downloaded from; the host of each asset is allowed already' }),
    assets: z
      .array(z.looseObject({ url: z.string().max(URL_MAX), path: z.string().max(PATH_MAX), sha256: z.string().max(64).optional() }))
      .max(LIST_MAX)
      .optional()
      .openapi({ description: 'Files to download, each to a repo-relative path' }),
    facts: z
      .array(z.looseObject({ id: z.string().max(200), question: z.string().max(LINE_MAX), sources: z.array(z.string().max(URL_MAX)).max(LIST_MAX).optional() }))
      .max(LIST_MAX)
      .optional()
      .openapi({ description: 'Values to look up and cite rather than recall' }),
  })
  .openapi('ExternalNeeds');

const Constraints = z.array(z.string().trim().min(1).max(LINE_MAX)).max(LIST_MAX);
const Scope = z.array(z.string().trim().min(1).max(PATH_MAX)).max(LIST_MAX);

export const CommissionRequest = z
  .object({
    id: z
      .string()
      .max(80)
      .regex(/^[a-z0-9][a-z0-9-]{2,}$/, 'lowercase kebab-case, 3-80 characters')
      .optional()
      .openapi({ description: 'Defaults to a slug of the title plus a short suffix. Only the operator token may choose one' }),
    title: z.string().trim().min(3).max(200),
    repo: z.string().min(1).max(201).regex(NAME).openapi({ description: "An enabled repo, or for the operator's own jobs one a worker is pinned to (see GET /repos)" }),
    description: z.string().trim().min(1).max(TEXT_MAX).openapi({ description: 'What should exist when done: behaviour, not implementation' }),
    constraints: Constraints.default([]),
    scope: Scope.default([]).openapi({ description: 'Path prefixes the job owns; empty means the whole repo' }),
    intent: z.enum(['production', 'spike', 'characterization']).default('production'),
    spendCeilingUsd: z.number().positive().max(1000).optional(),
    budget: Budget.optional(),
    external: ExternalNeeds.optional(),
    greenfield: z.boolean().optional().openapi({ description: 'The repo has no code yet: start it from an empty first commit. Refused by the worker when it does have some' }),
    simulate: z
      .enum(['done', 'failed', 'parked'])
      .optional()
      .openapi({ description: 'Outcome for workers running the simulated engine; ignored by a live engine' }),
  })
  // The factory's own rule, so a commission this API takes is one every other front door takes.
  .superRefine(({ external }, ctx) => {
    const problem = external === undefined ? null : externalNeedsProblem(external);
    if (problem !== null) ctx.addIssue({ code: 'custom', message: problem });
  })
  .openapi('CommissionRequest');

export const ProposalState = z.enum(['open', 'approved', 'rejected']).openapi('ProposalState');

/** The commission a proposal would run. `spec.evidence`, when present, quotes text from outside the factory. */
export const ProposedCommission = z
  .looseObject({
    id: z.string().openapi({ description: 'The id the job will have' }),
    title: z.string(),
    rootType: z.string().optional().openapi({ description: 'Set for maintenance work; absent for an ordinary commission' }),
    spec: z.record(z.string(), z.unknown()),
    scope: z.array(z.string()),
    budget: Budget,
    spendCeilingUsd: z.number().optional(),
  })
  .openapi('ProposedCommission');

export const ProposalView = z
  .object({
    id: z.string(),
    source: z.enum(['finding', 'signal', 'backlog']),
    title: z.string(),
    rationale: z.string(),
    repo: z.string().nullable(),
    orgId: z.string().nullable(),
    kind: z.enum(['product', 'improvement', 'maintenance']),
    evidence: z.array(z.string()).openapi({ description: 'Pointers to what prompted it: job ids and URLs' }),
    commission: ProposedCommission,
    state: ProposalState,
    revision: z.number().int().openapi({ description: 'Send it back with a decision; it changes when the proposal does' }),
    heldBecause: z.string().nullable(),
    filedAt: z.number().int(),
    updatedAt: z.number().int(),
    decision: z
      .object({ by: z.string(), at: z.number().int(), reason: z.string().nullable(), jobId: z.string().nullable() })
      .nullable(),
  })
  .openapi('Proposal');

const Revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).openapi({ description: 'The revision the decision was made on' });

/** Unknown members are refused, so nobody believes they changed something they may not. */
export const AcceptProposalRequest = z
  .strictObject({
    revision: Revision,
    edits: z
      .strictObject({
        title: CommissionRequest.shape.title.optional(),
        description: CommissionRequest.shape.description.optional(),
        constraints: Constraints.optional(),
        scope: Scope.optional(),
        intent: z.enum(['production', 'spike', 'characterization']).optional(),
        budget: Budget.optional(),
        spendCeilingUsd: CommissionRequest.shape.spendCeilingUsd,
      })
      .optional()
      .openapi({ description: 'What to change before it runs; what is left out runs as proposed' }),
  })
  .openapi('AcceptProposalRequest');

export const RejectProposalRequest = z
  .strictObject({ revision: Revision, reason: z.string().trim().min(1).max(1000) })
  .openapi('RejectProposalRequest');

export const AnswerRequest = z.object({ answer: z.string().trim().min(1).max(4000) }).openapi('AnswerRequest');

export interface GoalTreeNodeShape {
  goalId: string;
  goalType: string;
  title: string;
  parentId: string | null;
  state: z.infer<typeof GoalState>;
  startedAt: number;
  endedAt?: number | undefined;
  children: GoalTreeNodeShape[];
}

export const GoalTreeNode: z.ZodType<GoalTreeNodeShape> = z
  .object({
    goalId: z.string(),
    goalType: z.string(),
    title: z.string(),
    parentId: z.string().nullable(),
    state: GoalState,
    startedAt: z.number().int(),
    endedAt: z.number().int().optional(),
    get children(): z.ZodArray<z.ZodType<GoalTreeNodeShape>> {
      return z.array(GoalTreeNode);
    },
  })
  .openapi('GoalTreeNode');

/** A factory event as stored. Typed loosely here; `type` discriminates it. */
export const FactoryEvent = z
  .looseObject({ type: z.string(), at: z.number(), goalId: z.string() })
  .openapi('FactoryEvent');

export const StoredEvent = z.object({ seq: z.number().int(), event: FactoryEvent }).openapi('StoredEvent');

/** An event as lists and streams of them carry it. */
export const WireEvent = StoredEvent.extend({
  shortened: z
    .object({
      bytes: z.number().int().openapi({ description: 'Size of the whole event, as JSON' }),
      lists: z.record(z.string(), z.number().int()).openapi({ description: 'How many items each list that was cut really has, by its path in the event' }),
    })
    .optional()
    .openapi({ description: 'Present when the event was too large to send whole. Its long strings are cut, and say so. `GET /jobs/{jobId}/events/{seq}` has all of it' }),
}).openapi('WireEvent');

export const UsageTotals = z
  .object({
    promptTokens: z.number(),
    completionTokens: z.number(),
    cachedPromptTokens: z.number(),
    costUsd: z.number().optional(),
    cacheHitShare: z.number().optional(),
  })
  .openapi('UsageTotals');

export const Goal = z
  .looseObject({
    id: z.string(),
    type: z.string(),
    title: z.string(),
    parentId: z.string().nullable(),
    scope: z.array(z.string()),
  })
  .openapi('Goal');

export const Org = z
  .object({
    id: z.string().openapi({ description: 'The GitHub account id' }),
    login: z.string(),
    accountType: z.enum(['Organization', 'User']),
    status: z.enum(['active', 'suspended', 'uninstalled']).openapi({ description: "The App installation's standing on GitHub" }),
    houseKeyAllowed: z.boolean().optional().openapi({ description: "Whether its jobs may run on the operator's model key. Shown to factory admins" }),
  })
  .openapi('Org');

export const OrgMembership = Org.extend({
  role: z.enum(['collaborator', 'member', 'admin']).openapi({
    description: "`collaborator`: outside the org, with access to some of its repos. May use those, and is refused the org's spend, billing, caps, and keys",
  }),
}).openapi('OrgMembership');

export const JobId = z.string().max(ID_MAX).regex(NAME).openapi({ param: { name: 'jobId', in: 'path' } });
export const ProposalId = z.string().max(ID_MAX).regex(NAME).openapi({ param: { name: 'proposalId', in: 'path' } });
export const GoalId = z.string().max(ID_MAX).regex(NAME).openapi({ param: { name: 'goalId', in: 'path' } });
export const OrgId = z.string().regex(/^\d{1,20}$/, 'not a GitHub account id').openapi({ param: { name: 'orgId', in: 'path' }, description: 'The GitHub account id' });

export const ErrorBody = z.object({ error: z.string() }).openapi('Error');

const json = <S extends z.ZodType>(schema: S, description: string) => ({ content: { 'application/json': { schema } }, description });

/** The refusals any authorized route can answer with (see `authorization.ts`). */
export const refusals = {
  401: json(ErrorBody, 'Not signed in'),
  403: json(ErrorBody, 'The caller can see this but may not do it'),
  404: json(ErrorBody, 'No such thing, or none the caller may see'),
  503: json(ErrorBody, 'GitHub could not confirm access, or a part of the control plane this needs is not configured'),
};
