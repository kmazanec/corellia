/**
 * Whose model key an org's jobs run on (ADR-054): its admins manage the org's
 * own keys, and a factory admin decides whether it may use the operator's.
 */

import { createRoute, z } from '@hono/zod-openapi';

import { MODEL_PROVIDERS } from '../factory.js';
import type { Identity } from '../identity/identity.js';
import { actorOf } from './actor.js';
import { refuse, requireFactoryAdmin, requireOrgAdmin, requireOrgMember } from './authorization.js';
import { ErrorBody, refusals } from './schemas.js';
import { HouseKeyRequest, ModelKey, ModelKeys, ModelProvider, SetModelKeyRequest } from './settings-schemas.js';
import { apiRouter, wire } from './wire.js';

const json = <S extends z.ZodType>(schema: S, description: string) => ({ content: { 'application/json': { schema } }, description });

const orgId = z.string().min(1).openapi({ param: { name: 'orgId', in: 'path' }, description: 'The GitHub account id' });
const provider = ModelProvider.openapi({ param: { name: 'provider', in: 'path' } });

const listKeys = createRoute({
  method: 'get',
  path: '/orgs/{orgId}/model-keys',
  tags: ['settings'],
  summary: "An org's model keys, without their values",
  request: { params: z.object({ orgId }) },
  responses: { 200: json(ModelKeys, 'Keys'), ...refusals },
});

const setKey = createRoute({
  method: 'put',
  path: '/orgs/{orgId}/model-keys/{provider}',
  tags: ['settings'],
  summary: 'Save a model key, replacing any the org has for that provider, once the provider accepts it',
  request: {
    params: z.object({ orgId, provider }),
    body: { content: { 'application/json': { schema: SetModelKeyRequest } }, required: true },
  },
  responses: { 200: json(z.object({ key: ModelKey }), 'Saved'), ...refusals, 422: json(ErrorBody, 'The provider refused the key') },
});

const removeKey = createRoute({
  method: 'delete',
  path: '/orgs/{orgId}/model-keys/{provider}',
  tags: ['settings'],
  summary: 'Remove a model key. Jobs already running keep it until they stop',
  request: { params: z.object({ orgId, provider }) },
  responses: { 204: { description: 'Removed' }, ...refusals },
});

const allowHouseKey = createRoute({
  method: 'put',
  path: '/orgs/{orgId}/house-key',
  tags: ['settings'],
  summary: "Let an org's jobs run on the operator's model key, or stop letting them",
  request: {
    params: z.object({ orgId }),
    body: { content: { 'application/json': { schema: HouseKeyRequest } }, required: true },
  },
  responses: { 200: json(HouseKeyRequest, 'Decided'), ...refusals },
});

export function modelKeyRoutes(identity: Identity | undefined) {
  const modelKeys = () => identity?.modelKeys ?? refuse(503, 'model keys need DATABASE_URL and CORELLIA_SECRET_KEY on the host');

  return apiRouter()
    .openapi(listKeys, async (c) => {
      const { orgId } = c.req.valid('param');
      await requireOrgAdmin(c, orgId);
      const houseKeyAllowed = (await modelKeys().houseKeyAllowed(orgId)) ?? refuse(404, `no org ${orgId}`);
      return c.json({ keys: (await modelKeys().list(orgId)).map(shown), houseKeyAllowed }, 200);
    })
    .openapi(setKey, async (c) => {
      const { orgId, provider } = c.req.valid('param');
      await requireOrgAdmin(c, orgId);
      const { key, label = null } = c.req.valid('json');
      const result = await modelKeys().set(orgId, provider, { key, label, by: actorOf(c) });
      if ('saved' in result) return c.json({ key: shown(result.saved) }, 200);
      switch (result.problem) {
        case 'no-org':
          return refuse(404, `no org ${orgId}`);
        case 'unconfirmed':
          return refuse(503, `${MODEL_PROVIDERS[provider]!.label} could not be asked about this key, so nothing was changed; try again shortly`);
        case 'refused':
          return refuse(422, `the key was not saved: ${result.reason}`);
      }
    })
    .openapi(removeKey, async (c) => {
      const { orgId, provider } = c.req.valid('param');
      await requireOrgAdmin(c, orgId);
      if (!(await modelKeys().remove(orgId, provider))) return c.json({ error: `no ${provider} key` }, 404);
      return c.body(null, 204);
    })
    .openapi(allowHouseKey, async (c) => {
      const { orgId } = c.req.valid('param');
      // Whoever cannot see the org is told so before being told who may do this.
      await requireOrgMember(c, orgId);
      await requireFactoryAdmin(c);
      const { allowed } = c.req.valid('json');
      if (!(await modelKeys().allowHouseKey(orgId, allowed))) return c.json({ error: `no org ${orgId}` }, 404);
      return c.json({ allowed }, 200);
    });
}

/** The members a response may carry, picked one by one so a new column is not published by being added. */
const shown = (key: z.infer<typeof ModelKey>): z.infer<typeof ModelKey> =>
  wire(ModelKey, {
    provider: key.provider,
    label: key.label,
    last4: key.last4,
    setBy: key.setBy,
    setAt: key.setAt,
    status: key.status,
    checkedAt: key.checkedAt,
  });
