/**
 * Operator commands on the queue (ADR-051): commission a job, answer a parked
 * one, cancel one no worker has taken. Each needs write access to the job's
 * repo, writes through the {@link JobQueue}, and then syncs the read-model, so
 * the response carries the job as the console will show it.
 */

import { randomBytes } from 'node:crypto';

import { createRoute, z } from '@hono/zod-openapi';

import type { CommissionInput, ExternalNeeds, JobCommandResult, JobQueue, WorkerRecord } from '../factory.js';
import type { Identity } from '../identity/identity.js';
import { repoKey } from '../identity/repo-slug.js';
import type { ReadModel } from '../read-model/read-model.js';
import { requireSteerableJob } from './authorization.js';
import { commissionerFor } from './commissioner.js';
import { AnswerRequest, CommissionRequest, ErrorBody, JobId, JobView, refusals } from './schemas.js';
import { apiRouter, wire } from './wire.js';

const DEFAULT_BUDGET = { attempts: 3, tokens: 200_000, toolCalls: 200, wallClockMs: 1_800_000 };

const json = <S extends z.ZodType>(schema: S, description: string) => ({ content: { 'application/json': { schema } }, description });
const conflict = json(ErrorBody, 'The job is not in a state that allows this, or its id is taken');
const impossible = json(ErrorBody, 'The request names something that does not exist or may not be used');
const jobBody = z.object({ job: JobView });

const commission = createRoute({
  method: 'post',
  path: '/jobs',
  tags: ['commands'],
  summary: 'Commission a job: queue it for a worker serving its repo',
  request: { body: { content: { 'application/json': { schema: CommissionRequest } }, required: true } },
  responses: { 201: json(jobBody, 'Queued'), ...refusals, 409: conflict, 422: impossible },
});

const answer = createRoute({
  method: 'post',
  path: '/jobs/{jobId}/answer',
  tags: ['commands'],
  summary: 'Answer a parked job; it resumes on the worker holding its worktree',
  request: {
    params: z.object({ jobId: JobId }),
    body: { content: { 'application/json': { schema: AnswerRequest } }, required: true },
  },
  responses: { 200: json(jobBody, 'Answered and re-queued'), ...refusals, 409: conflict },
});

const cancel = createRoute({
  method: 'post',
  path: '/jobs/{jobId}/cancel',
  tags: ['commands'],
  summary: 'Cancel a job no worker has taken yet',
  request: { params: z.object({ jobId: JobId }) },
  responses: { 200: json(jobBody, 'Cancelled'), ...refusals, 409: conflict },
});

export function commandRoutes(model: ReadModel, queue: JobQueue | undefined, identity?: Identity) {
  const noQueue = { error: 'commissioning needs the shared Postgres (DATABASE_URL)' };

  /** Sync, then answer with the job as the console now shows it. */
  const settle = async (result: JobCommandResult) => {
    if (!result.ok) return result;
    await model.sync();
    return { ok: true as const, job: wire(JobView, model.job(result.job.id)) };
  };

  return apiRouter()
    .openapi(commission, async (c) => {
      if (!queue) return c.json(noQueue, 503);
      const req = c.req.valid('json');
      const commissioner = await commissionerFor(c, req.repo, identity);
      // Ids are shared by every org, so a chosen one that is taken would reveal another org's job.
      if (req.id !== undefined && c.get('caller').kind === 'user') return c.json({ error: 'only the operator token may choose a job id' }, 422);
      const repo = servedAs(req.repo, await queue.workers(), commissioner.orgId !== undefined);
      if (repo === undefined) return c.json({ error: `no registered worker serves ${req.repo}` }, 422);
      const result = await settle(await queue.enqueue(toCommission(req), repo, commissioner));
      if (!result.ok) return c.json({ error: result.message }, 409);
      return c.json({ job: result.job }, 201);
    })
    .openapi(answer, async (c) => {
      if (!queue) return c.json(noQueue, 503);
      const { jobId } = await requireSteerableJob(c, model, c.req.valid('param').jobId);
      const result = await settle(await queue.answer(jobId, c.req.valid('json').answer));
      if (!result.ok) return c.json({ error: result.message }, result.error === 'not-found' ? 404 : 409);
      return c.json({ job: result.job }, 200);
    })
    .openapi(cancel, async (c) => {
      if (!queue) return c.json(noQueue, 503);
      const { jobId } = await requireSteerableJob(c, model, c.req.valid('param').jobId);
      const result = await settle(await queue.cancel(jobId));
      if (!result.ok) return c.json({ error: result.message }, result.error === 'not-found' ? 404 : 409);
      return c.json({ job: result.job }, 200);
    });
}

/**
 * The key workers claim `repo` by. A repo GitHub vouched for matches whatever
 * case a worker spells it in, since GitHub treats the spellings as one repo.
 */
function servedAs(repo: string, workers: readonly WorkerRecord[], onGitHub: boolean): string | undefined {
  const served = workers.flatMap((w) => w.repos);
  return served.find((r) => r === repo) ?? (onGitHub ? served.find((r) => repoKey(r) === repoKey(repo)) : undefined);
}

function toCommission(req: z.infer<typeof CommissionRequest>): CommissionInput {
  return {
    id: req.id ?? `${slug(req.title)}-${randomBytes(3).toString('hex')}`,
    title: req.title,
    spec: {
      description: req.description,
      constraints: req.constraints,
      ...(req.simulate ? { simulate: req.simulate } : {}),
    },
    scope: req.scope,
    budget: req.budget ?? DEFAULT_BUDGET,
    intent: req.intent,
    ...(req.spendCeilingUsd !== undefined ? { spendCeilingUsd: req.spendCeilingUsd } : {}),
    ...(req.external !== undefined ? { external: req.external as ExternalNeeds } : {}),
    ...(req.greenfield !== undefined ? { greenfield: req.greenfield } : {}),
  };
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48).replace(/-$/, '') || 'job';
}
