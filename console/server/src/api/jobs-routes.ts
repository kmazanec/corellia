/**
 * The job read API: list jobs, one job's summary and goal tree, its events
 * from a cursor, one event whole, and one goal's detail for the inspector.
 */

import { createRoute, z } from '@hono/zod-openapi';

import { eventPage, wireEvent } from '../events/wire-event.js';
import type { GoalDetail } from '../read-model/job-index.js';
import type { ReadModel } from '../read-model/read-model.js';
import { requireVisibleJob, viewFor } from './authorization.js';
import type { View } from './caller.js';
import { Goal, GoalId, GoalTreeNode, JobId, JobView, refusals, StoredEvent, UsageTotals, WireEvent } from './schemas.js';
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

const More = z.boolean().openapi({ description: 'There are later events: ask for those after the last one here' });

const listJobEvents = createRoute({
  method: 'get',
  path: '/jobs/{jobId}/events',
  tags: ['jobs'],
  summary: "A job's events after a cursor, oldest first, each cut down when it is large",
  request: {
    params: z.object({ jobId: JobId }),
    query: z.object({
      after: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(5000).default(1000),
    }),
  },
  responses: {
    200: { content: { 'application/json': { schema: z.object({ events: z.array(WireEvent), more: More }) } }, description: 'Events' },
    401: unauthorized,
    404: notFound,
    503: unverified,
  },
});

const getJobEvent = createRoute({
  method: 'get',
  path: '/jobs/{jobId}/events/{seq}',
  tags: ['jobs'],
  summary: "One of a job's events, whole, however large it is",
  request: { params: z.object({ jobId: JobId, seq: z.coerce.number().int().min(1).openapi({ param: { name: 'seq', in: 'path' } }) }) },
  responses: { 200: { content: { 'application/json': { schema: StoredEvent } }, description: 'Event' }, 401: unauthorized, 404: notFound, 503: unverified },
});

const GoalDetailBody = z
  .object({ goal: Goal, node: GoalTreeNode, usage: UsageTotals.nullable(), events: z.array(WireEvent), more: More })
  .openapi('GoalDetail');

const getGoal = createRoute({
  method: 'get',
  path: '/jobs/{jobId}/goals/{goalId}',
  tags: ['jobs'],
  summary: 'One goal: spec, state, spend, and the events about it, the large ones cut down',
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
      const { events, more } = eventPage(index.events(jobId, after, limit + 1) ?? [], limit);
      return c.json({ events: wire(z.array(WireEvent), events), more }, 200);
    })
    .openapi(getJobEvent, async (c) => {
      const { jobId, seq } = c.req.valid('param');
      await requireVisibleJob(c, model, jobId);
      const stored = index.event(jobId, seq);
      if (!stored) return c.json({ error: `no event ${seq} in job ${jobId}` }, 404);
      return c.json(wire(StoredEvent, stored), 200);
    })
    .openapi(getGoal, async (c) => {
      const { jobId, goalId } = c.req.valid('param');
      await requireVisibleJob(c, model, jobId);
      const detail = index.goal(jobId, goalId);
      if (!detail) return c.json({ error: `no goal ${goalId} in job ${jobId}` }, 404);
      return c.json(wire(GoalDetailBody, { ...detail, goal: goalOnWire(detail), ...eventPage(detail.events) }), 200);
    });
}

/** The goal as the event that brought it is sent: one kind of large value, cut one way. */
function goalOnWire({ goal, events }: GoalDetail) {
  const received = events.find((s) => s.event.type === 'goal-received');
  const event = received && wireEvent(received).event;
  return event?.type === 'goal-received' ? event.goal : goal;
}
