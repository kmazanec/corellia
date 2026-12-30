/** What a job produced: the outline of all of it, and one body or one file's diff at a time. */

import { createRoute, z } from '@hono/zod-openapi';

import type { FactoryEvent } from '../factory.js';
import { fileDiff } from '../read-model/artifacts/diffs.js';
import { emittedBody } from '../read-model/artifacts/emissions.js';
import { jobArtifacts } from '../read-model/artifacts/job-artifacts.js';
import type { ReadModel } from '../read-model/read-model.js';
import { ArtifactBody, FileDiff, JobArtifacts } from './artifact-schemas.js';
import { requireVisibleJob } from './authorization.js';
import { ID_MAX, PATH_MAX } from './limits.js';
import { JobId, refusals } from './schemas.js';
import { apiRouter, wire } from './wire.js';

const { 401: unauthorized, 404: notFound, 503: unverified } = refusals;

const getArtifacts = createRoute({
  method: 'get',
  path: '/jobs/{jobId}/artifacts',
  tags: ['jobs'],
  summary: 'What a job produced: branches, changed files, acceptance results, emissions, knowledge, and lookups',
  request: { params: z.object({ jobId: JobId }) },
  responses: { 200: { content: { 'application/json': { schema: JobArtifacts } }, description: 'Artifacts' }, 401: unauthorized, 404: notFound, 503: unverified },
});

const getBody = createRoute({
  method: 'get',
  path: '/jobs/{jobId}/artifacts/body',
  tags: ['jobs'],
  summary: 'The text a goal emitted, or one of its files; the first 256 KiB of it',
  request: {
    params: z.object({ jobId: JobId }),
    query: z.object({
      goalId: z.string().min(1).max(ID_MAX),
      path: z.string().max(PATH_MAX).optional().openapi({ description: 'Which file, for an artifact made of files' }),
    }),
  },
  responses: { 200: { content: { 'application/json': { schema: ArtifactBody } }, description: 'Body' }, 401: unauthorized, 404: notFound, 503: unverified },
});

const getDiff = createRoute({
  method: 'get',
  path: '/jobs/{jobId}/artifacts/diff',
  tags: ['jobs'],
  summary: 'The lines a job changed in one file, as recorded when its run ended',
  request: { params: z.object({ jobId: JobId }), query: z.object({ path: z.string().min(1).max(PATH_MAX) }) },
  responses: { 200: { content: { 'application/json': { schema: FileDiff } }, description: 'Diff' }, 401: unauthorized, 404: notFound, 503: unverified },
});

export function artifactsRoutes(model: ReadModel, now: () => number = Date.now) {
  const eventsOf = (jobId: string): FactoryEvent[] => (model.index.events(jobId) ?? []).map((s) => s.event);
  return apiRouter()
    .openapi(getArtifacts, async (c) => {
      const { jobId } = await requireVisibleJob(c, model, c.req.valid('param').jobId);
      return c.json(wire(JobArtifacts, jobArtifacts(eventsOf(jobId), now())), 200);
    })
    .openapi(getBody, async (c) => {
      const { jobId } = await requireVisibleJob(c, model, c.req.valid('param').jobId);
      const { goalId, path } = c.req.valid('query');
      const body = emittedBody(eventsOf(jobId), goalId, path);
      if (body === null) return c.json({ error: `no such artifact in job ${jobId}` }, 404);
      return c.json(wire(ArtifactBody, body), 200);
    })
    .openapi(getDiff, async (c) => {
      const { jobId } = await requireVisibleJob(c, model, c.req.valid('param').jobId);
      const diff = fileDiff(eventsOf(jobId), c.req.valid('query').path);
      if (diff === null) return c.json({ error: `no diff of that file in job ${jobId}` }, 404);
      return c.json(wire(FileDiff, diff), 200);
    });
}
