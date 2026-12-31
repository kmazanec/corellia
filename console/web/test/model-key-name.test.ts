import { expect, it } from 'vitest';

import type { JobKey } from '../src/api/model-keys';
import { jobKeyName } from '../src/lib/model-key-name';

it('names the key a job ran on as its org knows it, and says so when it can no longer be named', () => {
  const cases: [JobKey, string][] = [
    [{ source: 'org', key: { provider: 'openrouter', label: 'Team key', last4: '7f3a' }, gone: false }, 'Team key …7f3a'],
    [{ source: 'org', key: { provider: 'openrouter', label: null, last4: '7f3a' }, gone: false }, 'OpenRouter …7f3a'],
    [{ source: 'org', key: null, gone: true }, 'A key since replaced or removed'],
    [{ source: 'org', key: null, gone: false }, "The org's own key"],
    [{ source: 'house', key: null, gone: false }, "The factory's key"],
    [{ source: null, key: null, gone: false }, '—'],
  ];
  for (const [key, name] of cases) expect(jobKeyName(key)).toBe(name);
});
