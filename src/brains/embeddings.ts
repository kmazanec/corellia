/**
 * The real {@link Embedder}: a fetch client for an OpenAI-compatible
 * `/embeddings` endpoint, and the environment that configures it.
 *
 * Setting a model is the operator's consent. Embedding sends the target repo's
 * text to the endpoint, so nothing is assumed: with no model named there is no
 * embedder, whatever other keys are present.
 *
 *   CORELLIA_EMBEDDINGS_MODEL         turns embedding on
 *   CORELLIA_EMBEDDINGS_BASE_URL      the endpoint (default: OpenRouter)
 *   CORELLIA_EMBEDDINGS_API_KEY_ENV   the NAME of the variable holding its key;
 *                                     a base URL with none is called without a key
 *   CORELLIA_EMBEDDINGS_COST_PER_MTOK dollars per million tokens, for endpoints
 *                                     that report no cost
 */

import { createHash } from 'node:crypto';
import type { Usage } from '../contract/goal.js';
import type { Embedder } from '../contract/semantic-index.js';

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const OPENROUTER_KEY_ENV = 'OPENROUTER_API_KEY';

/**
 * Charged per million tokens when neither the endpoint nor the operator says.
 * Set above the usual price of a hosted embedding model so the tree's ceiling
 * errs toward halting early, but far below the ceiling's own per-token fallback,
 * which is sized for completions and would charge one index build as a whole tree.
 */
export const ASSUMED_COST_PER_MTOK = 0.2;

const REQUEST_TIMEOUT_MS = 30_000;
const RETRY_DELAYS_MS = [1_000, 4_000];

export interface EmbeddingsConfig {
  model: string;
  baseUrl: string;
  /** Absent for an endpoint that takes no key, such as a local model server. */
  apiKey?: string;
  costPerMtok?: number;
}

/**
 * The configured endpoint, or null when embedding is off.
 *
 * @throws When a model is named but the rest cannot work. The message never
 *   quotes a value, in case a key was put where its variable's name belongs.
 */
export function embeddingsConfig(env: NodeJS.ProcessEnv = process.env): EmbeddingsConfig | null {
  const model = env['CORELLIA_EMBEDDINGS_MODEL'];
  if (!model) return null;

  const ownBaseUrl = env['CORELLIA_EMBEDDINGS_BASE_URL'] || undefined;
  const keyEnv = env['CORELLIA_EMBEDDINGS_API_KEY_ENV'] || (ownBaseUrl === undefined ? OPENROUTER_KEY_ENV : undefined);
  const apiKey = keyEnv === undefined ? undefined : env[keyEnv];
  if (keyEnv !== undefined && !apiKey) {
    throw new Error('the variable that should hold the embeddings key (CORELLIA_EMBEDDINGS_API_KEY_ENV names it) is not set');
  }

  const baseUrl = ownBaseUrl ?? OPENROUTER_BASE_URL;
  if (!URL.canParse(baseUrl)) throw new Error('CORELLIA_EMBEDDINGS_BASE_URL is not a URL');

  const rawCost = env['CORELLIA_EMBEDDINGS_COST_PER_MTOK'] || undefined;
  const costPerMtok = rawCost === undefined ? undefined : Number(rawCost);
  if (costPerMtok !== undefined && !(costPerMtok >= 0)) {
    throw new Error('CORELLIA_EMBEDDINGS_COST_PER_MTOK is not a non-negative number');
  }

  return {
    model,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    ...(apiKey ? { apiKey } : {}),
    ...(costPerMtok !== undefined ? { costPerMtok } : {}),
  };
}

/** Test seams: the network and the clock between retries. */
export interface EmbedderDeps {
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

export function httpEmbedder(config: EmbeddingsConfig, deps: EmbedderDeps = {}): Embedder {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleepFn = deps.sleepFn ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = deps.timeoutMs ?? REQUEST_TIMEOUT_MS;

  async function request(texts: readonly string[]): Promise<Response> {
    return fetchFn(`${config.baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.apiKey !== undefined ? { authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: config.model, input: texts }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  /** One request, tried again after a network failure, a rate limit, or a server error. */
  async function requestWithRetry(texts: readonly string[]): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const delay = RETRY_DELAYS_MS[attempt];
      try {
        const response = await request(texts);
        const isTransient = response.status === 429 || response.status >= 500;
        if (!isTransient || delay === undefined) return response;
      } catch (err) {
        if (delay === undefined) throw new Error(`embedding provider unreachable (${reasonOf(err, timeoutMs)})`);
      }
      await sleepFn(delay);
    }
  }

  return {
    space: spaceName(config),
    async embed(texts) {
      const response = await requestWithRetry(texts);
      if (!response.ok) throw new Error(`embedding provider answered HTTP ${response.status}`);
      const body = (await response.json().catch(() => null)) as EmbeddingsResponse | null;
      return { value: readVectors(body, texts.length), usage: readUsage(body, texts, config.costPerMtok) };
    },
  };
}

/** The endpoint and model as one opaque name, so credentials in a URL are not written into file names or rows. */
function spaceName(config: EmbeddingsConfig): string {
  return createHash('sha256').update(`${config.baseUrl}\n${config.model}`).digest('hex').slice(0, 24);
}

/** Why a request got no answer: a timeout, or the network error's code. The message could quote the URL. */
function reasonOf(err: unknown, timeoutMs: number): string {
  if (err instanceof Error && err.name === 'TimeoutError') return `no answer within ${timeoutMs} ms`;
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined;
  return typeof cause?.code === 'string' ? cause.code : 'request failed';
}

// ---------------------------------------------------------------------------
// Reading the response
// ---------------------------------------------------------------------------

interface EmbeddingsResponse {
  data?: { index?: number; embedding?: unknown }[];
  usage?: { prompt_tokens?: unknown; total_tokens?: unknown; cost?: unknown };
}

/** One vector per text in request order; a short, ragged, or non-numeric answer is refused whole. */
function readVectors(body: EmbeddingsResponse | null, expected: number): Float32Array[] {
  const vectors: Float32Array[] = [];
  for (const [position, item] of (body?.data ?? []).entries()) {
    if (Array.isArray(item.embedding)) vectors[item.index ?? position] = Float32Array.from(item.embedding as number[]);
  }
  const dimensions = vectors[0]?.length ?? 0;
  for (let i = 0; i < expected; i++) {
    const vector = vectors[i];
    if (vector === undefined || dimensions === 0 || vector.length !== dimensions || !vector.every(Number.isFinite)) {
      throw new Error('embedding provider returned a malformed answer');
    }
  }
  return vectors.slice(0, expected);
}

/** Reported tokens and cost where given; otherwise tokens by length and cost by rate. */
function readUsage(body: EmbeddingsResponse | null, texts: readonly string[], costPerMtok: number | undefined): Usage {
  const chars = texts.reduce((sum, text) => sum + text.length, 0);
  const reported = body?.usage;
  const promptTokens = amount(reported?.prompt_tokens) ?? amount(reported?.total_tokens) ?? Math.ceil(chars / 4);
  const costUsd = amount(reported?.cost) ?? (promptTokens * (costPerMtok ?? ASSUMED_COST_PER_MTOK)) / 1_000_000;
  return { promptTokens, completionTokens: 0, costUsd };
}

/** A reported figure safe to add to a spend total, else undefined. */
function amount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}
