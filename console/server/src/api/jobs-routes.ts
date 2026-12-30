/**
 * The job read API: list jobs, one job's summary and goal tree, its events
 * from a cursor, and one goal's detail for the inspector.
 */

import { createRoute, z } from '@hono/zod-openapi';

import type { ReadModel } from '../read-model/read-model.js';
import { requireVisibleJob, viewFor } from './authorization.js';
import type { View } from './caller.js';
import { Goal, GoalId, GoalTreeNode, JobId, JobView, refusals, StoredEvent, UsageTotals } from './schemas.js';
import { apiRouter, wire } from './wire.js';

const { 401: unauthorized, 404: notFound, 503: unverified } = refusals;

const listJobs = createRoute({
  method: 'get',
  path: '/jobs',
  tags: ['jobs'],
  summary: 'Every job the caller may see, most recently active first',
  responses: {
    200: { content: { 'application/json': { schema: z.object({ jobs: z.array(JobView), cursor: z.number().int() }) } }, description: 'Jobs' },
    401: unauthorized,
    503: unverified,
  },
});

const getJob = createRoute({
  method: 'get',
  path: '/jobs/{jobId}',
  tags: ['jobs'],
  summary: 'A job and its goal tree (null until its first event)',
  request: { params: z.object({ jobId: JobId }) },
  responses: {
    200: { content: { 'application/json': { schema: z.object({ job: JobView, tree: GoalTreeNode.nullable() }) } }, description: 'Job' },
    401: unauthorized,
    404: notFound,
    503: unverified,
  },
});

const listJobEvents = createRoute({
  method: 'get',
  path: '/jobs/{jobId}/events',
  tags: ['jobs'],
  summary: "A job's events after a cursor, oldest first",
  request: {
    params: z.object({ jobId: JobId }),
    query: z.object({
      after: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(5000).default(1000),
    }),
  },
  responses: {
    200: { content: { 'application/json': { schema: z.object({ events: z.array(StoredEvent) }) } }, description: 'Events' },
    401: unauthorized,
    404: notFound,
    503: unverified,
  },
});

const GoalDetailBody = z
  .object({ goal: Goal, node: GoalTreeNode, usage: UsageTotals.nullable(), events: z.array(StoredEvent) })
  .openapi('GoalDetail');

const getGoal = createRoute({
  method: 'get',
  path: '/jobs/{jobId}/goals/{goalId}',
  tags: ['jobs'],
  summary: 'One goal: spec, state, spend, and every event about it',
  request: { params: z.object({ jobId: JobId, goalId: GoalId }) },
  responses: {
    200: {
      content: {
        'application/json': {
          schema: GoalDetailBody,
        },
      },
      description: 'Goal detail',
    },
    401: unauthorized,
    404: notFound,
    503: unverified,
  },
});

/**
 * The jobs `view` shows and the newest event among them. The log's own cursor
 * counts every org's events, so only a caller who sees them all is given it.
 */
export function visibleJobs(model: ReadModel, view: View) {
  const jobs = model.jobs().filter((job) => view.seesJob(job));
  return { jobs, cursor: view.factoryAdmin ? model.cursor : Math.max(0, ...jobs.map((j) => j.lastSeq)) };
}

export function jobsRoutes(model: ReadModel) {
  const { index } = model;
  return apiRouter()
    .openapi(listJobs, async (c) => {
      const { jobs, cursor } = visibleJobs(model, await viewFor(c));
      return c.json({ jobs: wire(z.array(JobView), jobs), cursor }, 200);
    })
    .openapi(getJob, async (c) => {
      const { jobId } = c.req.valid('param');
      const job = await requireVisibleJob(c, model, jobId);
      const tree = index.tree(jobId);
      return c.json({ job: wire(JobView, job), tree: tree ? wire(GoalTreeNode, tree) : null }, 200);
    })
    .openapi(listJobEvents, async (c) => {
      const { jobId } = c.req.valid('param');
      const { after, limit } = c.req.valid('query');
      await requireVisibleJob(c, model, jobId);
      const events = index.events(jobId, after, limit) ?? [];
      return c.json({ events: wire(z.array(StoredEvent), events) }, 200);
    })
    .openapi(getGoal, async (c) => {
      const { jobId, goalId } = c.req.valid('param');
      await requireVisibleJob(c, model, jobId);
      const detail = index.goal(jobId, goalId);
      if (!detail) return c.json({ error: `no goal ${goalId} in job ${jobId}` }, 404);
      return c.json(wire(GoalDetailBody, detail), 200);
    });
}
