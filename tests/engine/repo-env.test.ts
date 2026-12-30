import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { repoEnv } from '../../src/engine/scrub-env.js';

/** Settings only compose reads: the ports it publishes. */
const COMPOSE_ONLY = ['HOST_PORT'];

describe('the environment of a program of the repo being worked on', () => {
  it('has nothing of what the operator set for the factory', () => {
    const names = [...readFileSync('.env.example', 'utf8').matchAll(/^#? ?([A-Z][A-Z0-9_]*)=/gm)].map((found) => found[1]!);
    expect(names).toContain('CORELLIA_MODELS_JSON');
    const env = repoEnv({ PATH: '/bin', ...Object.fromEntries(names.map((name) => [name, 'set'])) });
    expect(Object.keys(env).filter((name) => !COMPOSE_ONLY.includes(name))).toEqual(['PATH']);
  });

  it('keeps what the toolchain needs, and nothing secret', () => {
    const env = repoEnv({ PATH: '/bin', HOME: '/home/w', LANG: 'C', CI: '1', NPM_TOKEN: 's', MY_API_KEY: 's' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/w', LANG: 'C', CI: '1' });
  });
});
