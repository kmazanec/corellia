import { describe, expect, it, vi } from 'vitest';
import { ASSUMED_COST_PER_MTOK, embeddingsConfig, httpEmbedder } from '../../src/brains/embeddings.js';

const KEY = 'top-secret-value';

function respond(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
}

function embedderAnswering(...answers: (() => Response | Promise<Response>)[]) {
  const fetchFn = vi.fn(async (_url: string, _init: RequestInit) => {
    const answer = answers.shift();
    if (answer === undefined) throw new Error('unexpected request');
    return answer();
  });
  const sleeps: number[] = [];
  const embedder = httpEmbedder(
    { model: 'm', baseUrl: 'https://embed.example/v1', apiKey: KEY },
    { fetchFn: fetchFn as unknown as typeof fetch, sleepFn: async (ms) => void sleeps.push(ms) },
  );
  return { embedder, fetchFn, sleeps };
}

const vectors = (...rows: number[][]) => ({ data: rows.map((embedding, index) => ({ index, embedding })) });

describe('embeddingsConfig', () => {
  it('is off until a model is named, whatever keys are present', () => {
    expect(embeddingsConfig({ OPENROUTER_API_KEY: KEY })).toBeNull();
    expect(embeddingsConfig({ OPENROUTER_API_KEY: KEY, CORELLIA_EMBEDDINGS_MODEL: '' })).toBeNull();
  });

  it('defaults to OpenRouter and its key', () => {
    expect(embeddingsConfig({ OPENROUTER_API_KEY: KEY, CORELLIA_EMBEDDINGS_MODEL: 'm' })).toEqual({
      model: 'm', baseUrl: 'https://openrouter.ai/api/v1', apiKey: KEY,
    });
  });

  it('never sends the OpenRouter key to another endpoint', () => {
    expect(embeddingsConfig({
      OPENROUTER_API_KEY: KEY,
      CORELLIA_EMBEDDINGS_MODEL: 'm',
      CORELLIA_EMBEDDINGS_BASE_URL: 'http://localhost:11434/v1/',
      CORELLIA_EMBEDDINGS_COST_PER_MTOK: '0',
    })).toEqual({ model: 'm', baseUrl: 'http://localhost:11434/v1', costPerMtok: 0 });
  });

  it('refuses a key variable that is not set, without quoting it', () => {
    const attempt = () => embeddingsConfig({ CORELLIA_EMBEDDINGS_MODEL: 'm', CORELLIA_EMBEDDINGS_API_KEY_ENV: KEY });
    expect(attempt).toThrow(/is not set/);
    expect(attempt).not.toThrow(new RegExp(KEY));
  });
});

describe('httpEmbedder', () => {
  it('posts the texts and returns their vectors in request order', async () => {
    const { embedder, fetchFn } = embedderAnswering(() =>
      respond({
        data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }],
        usage: { prompt_tokens: 7, total_tokens: 7, cost: 0.25 },
      }),
    );
    const { value, usage } = await embedder.embed(['a', 'b']);
    expect(value.map((v) => [...v])).toEqual([[1, 0], [0, 1]]);
    expect(usage).toEqual({ promptTokens: 7, completionTokens: 0, costUsd: 0.25 });

    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://embed.example/v1/embeddings');
    expect(JSON.parse(init.body as string)).toEqual({ model: 'm', input: ['a', 'b'] });
    expect((init.headers as Record<string, string>)['authorization']).toBe(`Bearer ${KEY}`);
  });

  it('prices tokens itself when the endpoint reports no usable cost', async () => {
    const { embedder } = embedderAnswering(
      () => respond({ ...vectors([1]), usage: { prompt_tokens: 1_000_000, cost: null } }),
      () => respond(vectors([1])),
    );
    expect((await embedder.embed(['a'])).usage.costUsd).toBe(ASSUMED_COST_PER_MTOK);
    expect((await embedder.embed(['x'.repeat(400)])).usage.promptTokens).toBe(100);
  });

  it('tries again after a rate limit or a dropped connection, then gives up', async () => {
    const recovering = embedderAnswering(
      () => respond('slow down', 429),
      () => Promise.reject(new TypeError('fetch failed')),
      () => respond(vectors([1])),
    );
    expect((await recovering.embedder.embed(['a'])).value).toHaveLength(1);
    expect(recovering.sleeps).toHaveLength(2);

    const down = embedderAnswering(...Array(3).fill(() => respond('down', 503)));
    await expect(down.embedder.embed(['a'])).rejects.toThrow('HTTP 503');
  });

  it('does not retry a refusal, and repeats nothing the provider said about the key', async () => {
    const { embedder, fetchFn } = embedderAnswering(() => respond(`bad key ${KEY}`, 401));
    await expect(embedder.embed(['a'])).rejects.toThrow(/^embedding provider answered HTTP 401$/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('gives up on a provider that does not answer in time', async () => {
    const hang = (_url: unknown, init: RequestInit): Promise<Response> =>
      new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
    const embedder = httpEmbedder(
      { model: 'm', baseUrl: 'https://embed.example/v1' },
      { fetchFn: hang as unknown as typeof fetch, sleepFn: async () => {}, timeoutMs: 5 },
    );
    await expect(embedder.embed(['a'])).rejects.toThrow('no answer within 5 ms');
  });

  it.each([
    ['too few vectors', vectors([1, 0])],
    ['vectors of different sizes', vectors([1, 0], [1])],
    ['something other than numbers', { data: [{ embedding: ['x'] }, { embedding: ['y'] }] }],
    ['no JSON', 'oops'],
  ])('refuses an answer with %s', async (_what, body) => {
    const { embedder } = embedderAnswering(() => respond(body));
    await expect(embedder.embed(['a', 'b'])).rejects.toThrow('malformed answer');
  });

  it('names its vector space by endpoint and model, revealing neither', () => {
    const space = (model: string, baseUrl: string) => httpEmbedder({ model, baseUrl }).space;
    const one = space('m', 'https://user:pass@embed.example/v1');
    expect(one).toBe(space('m', 'https://user:pass@embed.example/v1'));
    expect(one).not.toBe(space('n', 'https://user:pass@embed.example/v1'));
    expect(one).toMatch(/^[0-9a-f]+$/);
  });
});
