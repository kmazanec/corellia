/**
 * How each goal type does over a window, counted over the jobs the caller may
 * see and nothing else: a type only hidden jobs used does not appear.
 */

import { createRoute, z } from '@hono/zod-openapi';

import { recordByGoalType, type GoalTypeRecord as GoalTypeRecordShape } from '../factory.js';
import type { ReadModel } from '../read-model/read-model.js';
import { viewFor } from './authorization.js';
import { visibleJobs } from './jobs-routes.js';
import { refusals } from './schemas.js';
import { apiRouter, wire } from './wire.js';

const DAY_MS = 24 * 60 * 60_000;
const WINDOW_MS = { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS, all: Number.POSITIVE_INFINITY } as const;

const StatsWindow = z.enum(['24h', '7d', '30d', 'all']).openapi('StatsWindow');

const GoalTypeRecord: z.ZodType<GoalTypeRecordShape> = z
  .object({
    goalType: z.string(),
    runs: z.number().int().openapi({ description: 'Goals of this type that started in the window' }),
    finished: z.number().int().openapi({ description: 'Runs that ended, delivered or not' }),
    firstTry: z.number().int().openapi({ description: 'Runs delivered in one attempt with no failing verdict and no question asked; the first-try rate is this over `finished`' }),
    attempts: z.number().int().openapi({ description: 'One per run, and one more for each repair, move up a tier, later round, and restart' }),
    escalations: z.number().int().openapi({ description: 'Moves to a stronger model tier' }),
    blocked: z.number().int().openapi({ description: 'Runs that ended with a blocker or are parked on a question' }),
    costUsd: z.number().nullable().openapi({ description: "The runs' own model calls; a child goal counts under its own type" }),
  })
  .openapi('GoalTypeRecord');

const StatsBody = z.object({
  window: StatsWindow,
  jobs: z.number().int().openapi({ description: 'Jobs the caller may see that had a goal start in the window' }),
  types: z.array(GoalTypeRecord),
});

const goalTypeStats = createRoute({
  method: 'get',
  path: '/stats/goal-types',
  tags: ['stats'],
  summary: 'How each goal type does, over the jobs the caller may see',
  request: { query: z.object({ window: StatsWindow.default('30d') }) },
  responses: { 200: { content: { 'application/json': { schema: StatsBody } }, description: 'Stats' }, 401: refusals[401], 503: refusals[503] },
});

export function statsRoutes(model: ReadModel, now: () => number = Date.now) {
  return apiRouter().openapi(goalTypeStats, async (c) => {
    const { window } = c.req.valid('query');
    const since = now() - WINDOW_MS[window];
    const runsByJob = visibleJobs(model, await viewFor(c))
      .jobs.map((job) => model.index.runs(job.jobId).filter((run) => run.startedAt >= since))
      .filter((runs) => runs.length > 0);
    return c.json(wire(StatsBody, { window, jobs: runsByJob.length, types: recordByGoalType(runsByJob.flat()) }), 200);
  });
}
