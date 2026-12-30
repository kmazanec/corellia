/**
 * Asking a model provider whether a key works, with a call that costs nothing.
 *
 * Only the provider's own answer can condemn a key. An outage, a rate limit, or
 * an answer this module does not understand is `unknown`, which says nothing
 * about the key. Nothing thrown or returned here carries the key or the
 * provider's text, which may quote part of it.
 */

import type { KeyStatus, ModelProvider } from '../db/schema.js';
import { keyFault } from '../factory.js';

const TIMEOUT_MS = 8_000;

interface Check {
  url: string;
  /** How the provider is sent its key. */
  headers: (key: string) => Record<string, string>;
  /** Reads a successful answer; absent when success alone says the key works. */
  read?: (body: unknown) => KeyStatus;
}

const CHECKS: Record<ModelProvider, Check> = {
  openrouter: {
    url: 'https://openrouter.ai/api/v1/key',
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    read: readOpenRouterKey,
  },
  anthropic: {
    url: 'https://api.anthropic.com/v1/models?limit=1',
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
  },
};

export async function checkKey(provider: ModelProvider, key: string, fetchImpl: typeof fetch): Promise<KeyStatus | 'unknown'> {
  const { url, headers, read } = CHECKS[provider];
  try {
    const response = await fetchImpl(url, {
      headers: headers(key),
      // A redirect would carry the key to an address nobody chose.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    // A provider answers in JSON; anything else came from something in between.
    const body: unknown = JSON.parse(text);
    if (response.ok) return read?.(body) ?? 'valid';
    return keyFault(response.status, text) ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/** OpenRouter answers for a key that cannot run a job too: one at its limit, or one that only manages other keys. */
function readOpenRouterKey(body: unknown): KeyStatus {
  const { limit_remaining: remaining, is_management_key: managesKeys } =
    (body as { data?: { limit_remaining?: number | null; is_management_key?: boolean } }).data ?? {};
  if (managesKeys === true) return 'forbidden';
  return typeof remaining === 'number' && remaining <= 0 ? 'out-of-credit' : 'valid';
}
