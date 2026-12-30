import { describe, expect, it } from 'vitest';

import { keyedFetch, keyFault, type KeyFault } from '../../src/brains/keyed-fetch.js';

const KEYS = { OPENROUTER_API_KEY: 'sk-or-secret', ANTHROPIC_API_KEY: 'sk-ant-secret' };
const onOpenRouter = { headers: { Authorization: `Bearer ${KEYS.OPENROUTER_API_KEY}` } };
const onAnthropic = { headers: { 'x-api-key': KEYS.ANTHROPIC_API_KEY } };

function setup(answer: () => Response | Promise<Response>, watch = true) {
  let calls = 0;
  const refusals: Array<[string, KeyFault]> = [];
  const send = keyedFetch({
    keys: KEYS,
    ...(watch ? { onKeyRefused: (name: string, fault: KeyFault) => refusals.push([name, fault]) } : {}),
    fetchImpl: async () => {
      calls += 1;
      return answer();
    },
  });
  return { send, refusals, calls: () => calls };
}

describe('keyFault', () => {
  it.each([
    [401, 'No auth credentials found', 'invalid'],
    [402, 'Insufficient credits', 'out-of-credit'],
    [400, 'Your credit balance is too low to access the API', 'out-of-credit'],
    [403, 'Key limit exceeded', 'out-of-credit'],
    [403, 'This key may not use that model', 'forbidden'],
    [403, 'Your input was flagged by moderation', null],
    [400, 'max_tokens must be positive', null],
    [429, 'Rate limit exceeded', null],
    [500, 'oops', null],
  ])('reads %i "%s" as %s', (status, body, fault) => {
    expect(keyFault(status, body)).toBe(fault);
  });
});

describe('keyedFetch', () => {
  it('reports a refused key once, then answers for it without sending it again', async () => {
    const { send, refusals, calls } = setup(() => new Response('invalid key', { status: 401 }));
    for (let i = 0; i < 3; i++) {
      const response = await send('https://provider.test', onOpenRouter);
      expect([response.status, await response.text()]).toEqual([401, 'invalid key']);
    }
    expect(refusals).toEqual([['OPENROUTER_API_KEY', 'invalid']]);
    expect(calls()).toBe(1);

    await send('https://other.test', onAnthropic);
    expect(refusals.map(([name]) => name)).toEqual(['OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY']);
  });

  it('blames no key for a refusal by an endpoint that was sent none', async () => {
    const { send, refusals } = setup(() => new Response('no', { status: 401 }));
    expect((await send('http://localhost:11434', { headers: { 'content-type': 'application/json' } })).status).toBe(401);
    expect(refusals).toEqual([]);
  });

  it('lets every call through when nobody watches for refusals', async () => {
    const { send, calls } = setup(() => new Response('no', { status: 401 }), false);
    await send('https://provider.test', onOpenRouter);
    await send('https://provider.test', onOpenRouter);
    expect(calls()).toBe(2);
  });

  it('takes the keys out of an error answer and a thrown error, keeping the error recognisable', async () => {
    const answered = setup(() => new Response(`bad key ${KEYS.OPENROUTER_API_KEY}`, { status: 400 }));
    expect(await (await answered.send('https://provider.test', onOpenRouter)).text()).toBe('bad key [redacted key]');

    const thrown = setup(() => {
      throw Object.assign(new Error(`bad header ${KEYS.OPENROUTER_API_KEY}`), { name: 'TimeoutError' });
    });
    const err = (await thrown.send('https://provider.test', onOpenRouter).catch((e: unknown) => e)) as Error;
    expect([err.name, err.message]).toEqual(['TimeoutError', 'bad header [redacted key]']);
  });

  it('hands a good answer back untouched', async () => {
    const good = new Response('fine');
    expect(await setup(() => good).send('https://provider.test', onOpenRouter)).toBe(good);
  });
});
