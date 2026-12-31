/** What a commission may ask for, held to the factory's own rules. */

import { describe, expect, it } from 'vitest';

import { createApp } from '../src/api/app.js';
import { CommissionRequest } from '../src/api/schemas.js';
import { MemoryEventSource } from '../src/events/event-source.js';
import { externalNeedsProblem, MemoryJobQueue } from '../src/factory.js';
import { ReadModel } from '../src/read-model/read-model.js';

const base = { title: 'A tax estimator', repo: 'acme/tax', description: 'Estimates tax' };
const asset = { url: 'https://www.irs.gov/pub/irs-pdf/f1040.pdf', path: 'assets/f1040.pdf' };
const fact = { id: 'standard-deduction', question: 'What is the standard deduction?' };

const EXTERNALS: unknown[] = [
  {},
  { hosts: ['www.irs.gov', 'example.com:8443'] },
  { hosts: ['https://www.irs.gov/'] },
  { hosts: ['*.irs.gov'] },
  { hosts: 'www.irs.gov' },
  { assets: [asset] },
  { assets: [{ ...asset, sha256: 'ab'.repeat(32) }] },
  { assets: [{ ...asset, sha256: 'nope' }] },
  { assets: [{ ...asset, url: 'http://www.irs.gov/f.pdf' }] },
  { assets: [{ ...asset, url: 'https://user:pass@www.irs.gov/f.pdf' }] },
  { assets: [{ ...asset, path: '../outside.pdf' }] },
  { assets: [{ ...asset, path: '/etc/passwd' }] },
  { assets: [asset, asset] },
  { assets: [{ ...asset, note: 'kept from the form' }] },
  { facts: [fact] },
  { facts: [{ ...fact, sources: ['https://www.irs.gov/'] }] },
  { facts: [{ ...fact, sources: ['javascript:alert(1)'] }] },
  { facts: [{ ...fact, id: 'Not Kebab' }] },
  { facts: [{ id: 'x' }] },
  { facts: [fact, fact] },
  { files: [] },
  [],
  null,
];

describe('commission requests', () => {
  it('accepts exactly the outside needs every other front door accepts', () => {
    const verdicts = EXTERNALS.map((external) => [JSON.stringify(external), CommissionRequest.safeParse({ ...base, external }).success]);
    expect(verdicts).toEqual(EXTERNALS.map((external) => [JSON.stringify(external), externalNeedsProblem(external) === null]));
    expect(new Set(verdicts.map(([, ok]) => ok)).size).toBe(2);
  });

  const setup = async () => {
    const queue = new MemoryJobQueue();
    await queue.register({ id: 'w1', repos: ['acme/tax'], host: 'h' });
    const model = new ReadModel(new MemoryEventSource(), queue);
    const app = createApp({ model, token: 't', queue });
    const post = (body: unknown) => app.request('/api/jobs', { method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { queue, post };
  };

  it('hands the worker the needs and the greenfield flag as they were asked for', async () => {
    const { queue, post } = await setup();
    const external = { hosts: ['www.irs.gov'], assets: [asset], facts: [{ ...fact, sources: ['https://www.irs.gov/'] }] };
    expect((await post({ ...base, id: 'with-needs', external, greenfield: true })).status).toBe(201);
    expect((await queue.get('with-needs'))!.input).toMatchObject({ external, greenfield: true });
    expect((await post({ ...base, id: 'without' })).status).toBe(201);
    const plain = (await queue.get('without'))!.input;
    expect('external' in plain || 'greenfield' in plain).toBe(false);
  });

  it('answers with the factory\'s own sentence, and never reads "false" as consent', async () => {
    const { post } = await setup();
    const refused = await post({ ...base, external: { hosts: ['https://www.irs.gov/'] } });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe(externalNeedsProblem({ hosts: ['https://www.irs.gov/'] })!);
    expect((await post({ ...base, greenfield: 'false' })).status).toBe(400);
  });
});
