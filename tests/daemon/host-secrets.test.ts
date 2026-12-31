import { describe, expect, it } from 'vitest';

import { withholdSecrets } from '../../src/daemon/host-secrets.js';

describe('withholdSecrets', () => {
  it('takes every secret out of the environment and hands back the whole of it', () => {
    const env: NodeJS.ProcessEnv = {
      PATH: '/bin',
      DATABASE_URL: 'postgres://u:p@db/x',
      OPENROUTER_API_KEY: 'a',
      GITHUB_APP_PRIVATE_KEY: 'b',
      CORELLIA_SECRET_KEY: 'c',
      STRIPE_SECRET_KEY: 'f',
      STRIPE_WEBHOOK_SECRET: 'g',
      LAN_LLM_AUTH: 'd',
      CORELLIA_NOTIFY_WEBHOOK: 'https://hooks.example/T0/secret',
      CORELLIA_OTLP_HEADERS: '{"authorization":"e"}',
      CORELLIA_MODELS_JSON: JSON.stringify([{ id: 'local/m', endpoint: { baseUrl: 'http://localhost', apiKeyEnv: 'LAN_LLM_AUTH' } }]),
    };
    const before = { ...env };
    expect(withholdSecrets(env)).toEqual(before);
    expect(Object.keys(env).sort()).toEqual(['CORELLIA_MODELS_JSON', 'PATH']);
  });
});
