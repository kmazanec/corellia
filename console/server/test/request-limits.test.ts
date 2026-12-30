/** No caller, signed in or not, may make the console take in more than a request needs. */

import { describe, expect, it } from 'vitest';

import { createApp } from '../src/api/app.js';
import { MemoryEventSource } from '../src/events/event-source.js';
import { MemoryJobQueue } from '../src/factory.js';
import { ReadModel } from '../src/read-model/read-model.js';

interface Schema {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  enum?: unknown[];
  const?: unknown;
  maxLength?: number;
  maxItems?: number;
  maximum?: number;
}
interface Operation {
  requestBody?: { content: Record<string, { schema: Schema }> };
}
interface Doc {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

const headers = { authorization: 'Bearer t', 'content-type': 'application/json' };

async function setup() {
  const queue = new MemoryJobQueue();
  await queue.register({ id: 'w1', repos: ['acme/tax'], host: 'h' });
  const app = createApp({ model: new ReadModel(new MemoryEventSource(), queue), token: 't', queue });
  const doc = (await (await app.request('/api/openapi.json')).json()) as Doc;
  const operations = Object.entries(doc.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) => ({ name: `${method.toUpperCase()} ${path}`, path, method, operation })));
  const commission = (over: object) => app.request('/api/jobs', { method: 'POST', headers, body: JSON.stringify({ title: 'A tax estimator', repo: 'acme/tax', description: 'Estimates tax', ...over }) });
  return { app, doc, operations, commission };
}

/** The members of `schema` that would take any amount. */
function unbounded(schema: Schema, doc: Doc, at: string): string[] {
  if (schema.$ref) return unbounded(doc.components.schemas[schema.$ref.split('/').at(-1)!]!, doc, at);
  const types = [schema.type ?? []].flat();
  const fixed = schema.enum !== undefined || schema.const !== undefined;
  return [
    ...(types.includes('string') && !fixed && schema.maxLength === undefined ? [at] : []),
    ...(types.includes('array') && schema.maxItems === undefined ? [at] : []),
    ...((types.includes('number') || types.includes('integer')) && schema.maximum === undefined ? [at] : []),
    ...Object.entries(schema.properties ?? {}).flatMap(([name, member]) => unbounded(member, doc, `${at}.${name}`)),
    ...(typeof schema.additionalProperties === 'object' ? unbounded(schema.additionalProperties, doc, `${at}.*`) : []),
    ...(schema.items ? unbounded(schema.items, doc, `${at}[]`) : []),
    ...[...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])].flatMap((s) => unbounded(s, doc, at)),
  ];
}

describe('request limits', () => {
  it('turn away a body no request needs, on every route that reads one', async () => {
    const { app, operations } = await setup();
    const writes = operations.filter(({ operation }) => operation.requestBody?.content['application/json']);
    expect(writes.length).toBeGreaterThan(10);
    const body = JSON.stringify({ padding: 'x'.repeat(1024 * 1024) });
    for (const { name, method, path } of writes) {
      const res = await app.request(`/api${path.replace(/\{\w+\}/g, '1')}`, { method: method.toUpperCase(), headers, body });
      expect(res.status, name).toBe(413);
    }
  });

  it('bound every member of every request body', async () => {
    const { doc, operations } = await setup();
    const loose = operations.flatMap(({ name, operation }) =>
      Object.values(operation.requestBody?.content ?? {}).flatMap(({ schema }) => unbounded(schema, doc, name)),
    );
    expect(loose).toEqual([]);
  });

  it('leave room for a long issue pasted whole, and for no more', async () => {
    const { commission } = await setup();
    expect((await commission({ description: 'x'.repeat(64 * 1024) })).status).toBe(201);
    expect((await commission({ description: 'x'.repeat(64 * 1024 + 1) })).status).toBe(400);
    expect((await commission({ constraints: Array.from({ length: 201 }, () => 'c') })).status).toBe(400);
  });
});
