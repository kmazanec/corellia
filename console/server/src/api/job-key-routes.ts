/**
 * Which model key a job ran on, for whoever manages the org's keys (ADR-053).
 *
 * It is a route of its own because a job is shown to everyone who may read its
 * repo, and an org's keys only to the org's admins.
 */

import { createRoute, z } from '@hono/zod-openapi';

import type { Identity } from '../identity/identity.js';
import type { ReadModel } from '../read-model/read-model.js';
import { refuse, requireFactoryAdmin, requireOrgAdmin, requireVisibleJob } from './authorization.js';
import { JobId, refusals } from './schemas.js';
import { ModelKey } from './settings-schemas.js';
import { apiRouter, wire } from './wire.js';

const JobModelKey = z
  .object({
    source: z.enum(['org', 'house']).nullable().openapi({ description: "Whose key the last claim ran on: the org's own, or the operator's. Null until a worker has given the job one" }),
    key: ModelKey.pick({ provider: true, label: true, last4: true }).nullable().openapi({ description: "The org's key, while the org still has it" }),
    gone: z.boolean().openapi({ description: 'Whether the org has replaced or removed that key since' }),
  })
  .openapi('JobModelKey');

const getJobKey = createRoute({
  method: 'get',
  path: '/jobs/{jobId}/model-key',
  tags: ['jobs'],
  summary: 'Which model key a job last ran on, for an admin of its org',
  request: { params: z.object({ jobId: JobId }) },
  responses: { 200: { content: { 'application/json': { schema: JobModelKey } }, description: 'Key' }, ...refusals },
});

export function jobKeyRoutes(model: ReadModel, identity: Identity | undefined) {
  return apiRouter().openapi(getJobKey, async (c) => {
    const { jobId } = c.req.valid('param');
    const { queue } = await requireVisibleJob(c, model, jobId);
    await (queue?.orgId ? requireOrgAdmin(c, queue.orgId) : requireFactoryAdmin(c));
    const modelKeys = identity?.modelKeys ?? refuse(503, 'model keys need DATABASE_URL and CORELLIA_SECRET_KEY on the host');
    return c.json(wire(JobModelKey, await modelKeys.ofJob(jobId)), 200);
  });
}
