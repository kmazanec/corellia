/**
 * The environment a brain is built from, split into what is secret and what is
 * not (ADR-053).
 *
 * The provider configs read one env-shaped map. For a job that map is the
 * factory's model settings plus that job's keys, and nothing else, so a key the
 * job was not given is absent rather than borrowed from the factory.
 */

import { readFileSync } from 'node:fs';

import { ANTHROPIC_API_KEY_ENV } from './anthropic-provider.js';
import { assembleCatalog } from './model-catalog.js';

type Env = Readonly<Record<string, string | undefined>>;

/** The providers a stored key can be for, by the name the key table uses. */
export const MODEL_PROVIDERS: Readonly<Record<string, { env: string; label: string }>> = {
  openrouter: { env: 'OPENROUTER_API_KEY', label: 'OpenRouter' },
  anthropic: { env: ANTHROPIC_API_KEY_ENV, label: 'Anthropic' },
};

/** The key no job can do without: the default provider for the whole catalog. */
export const REQUIRED_KEY = 'OPENROUTER_API_KEY';

/** The settings that choose models. They name keys at most, never hold one. */
const MODEL_SETTINGS = ['CORELLIA_MODELS_JSON', 'CORELLIA_MODEL_LOW', 'CORELLIA_MODEL_MID', 'CORELLIA_MODEL_HIGH'];

/** The operator's own model keys: each provider's, and any a catalog endpoint names. */
export function houseModelKeys(host: Env): Record<string, string> {
  const { catalog } = assembleCatalog(host as NodeJS.ProcessEnv, (path) => readFileSync(path, 'utf8'));
  const names = [
    ...Object.values(MODEL_PROVIDERS).map((provider) => provider.env),
    ...catalog.flatMap((spec) => spec.endpoint?.apiKeyEnv ?? []),
  ];
  return pick(host, names);
}

/** The map one job's brain is built from: the host's model settings and the job's keys. */
export function jobModelEnv(host: Env, keys: Readonly<Record<string, string>>): Record<string, string> {
  return { ...pick(host, MODEL_SETTINGS), ...keys };
}

function pick(env: Env, names: readonly string[]): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of names) {
    const value = env[name];
    if (value !== undefined && value !== '') picked[name] = value;
  }
  return picked;
}
