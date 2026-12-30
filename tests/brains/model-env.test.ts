import { describe, expect, it } from 'vitest';

import { houseModelKeys, jobModelEnv } from '../../src/brains/model-env.js';

const HOST = {
  OPENROUTER_API_KEY: 'sk-or-house',
  ANTHROPIC_API_KEY: '',
  LAN_LLM_AUTH: 'lan-secret',
  GITHUB_TOKEN: 'ghp_house',
  CORELLIA_MODEL_LOW: 'local/tiny',
  CORELLIA_MODELS_JSON: JSON.stringify([
    { id: 'local/tiny', endpoint: { baseUrl: 'http://localhost:11434/v1', apiKeyEnv: 'LAN_LLM_AUTH' } },
  ]),
};

describe('the environment a brain is built from', () => {
  it("counts every key the operator's catalog reads as a house key, and nothing else", () => {
    expect(houseModelKeys(HOST)).toEqual({ OPENROUTER_API_KEY: 'sk-or-house', LAN_LLM_AUTH: 'lan-secret' });
  });

  it("gives a job the host's model settings and only its own keys", () => {
    expect(jobModelEnv(HOST, { OPENROUTER_API_KEY: 'sk-or-acme' })).toEqual({
      CORELLIA_MODEL_LOW: HOST.CORELLIA_MODEL_LOW,
      CORELLIA_MODELS_JSON: HOST.CORELLIA_MODELS_JSON,
      OPENROUTER_API_KEY: 'sk-or-acme',
    });
  });
});
