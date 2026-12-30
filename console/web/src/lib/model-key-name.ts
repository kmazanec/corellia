/** What to call a model key, and the one a job ran on, without ever holding a key. */

import type { JobKey, ModelProvider } from '../api/model-keys';

export const PROVIDER_NAME: Record<ModelProvider, string> = { openrouter: 'OpenRouter', anthropic: 'Anthropic' };

/** The key a job last ran on, as an admin of its org would know it. */
export function jobKeyName({ source, key, gone }: JobKey): string {
  if (source === null) return '—';
  if (source === 'house') return "The factory's key";
  if (key !== null) return `${key.label ?? PROVIDER_NAME[key.provider]} …${key.last4}`;
  return gone ? 'A key since replaced or removed' : "The org's own key";
}
