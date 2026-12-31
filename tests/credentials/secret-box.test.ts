import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { createSecretBox, secretBoxFromEnv } from '../../src/credentials/secret-box.js';

const KEY = randomBytes(32).toString('base64');

describe('secret box', () => {
  it('opens what it sealed, and never seals the same value the same way twice', () => {
    const box = createSecretBox(KEY);
    const a = box.seal('sk-or-secret', 'org-key:1:openrouter');
    const b = box.seal('sk-or-secret', 'org-key:1:openrouter');
    expect(a).not.toBe(b);
    expect(a).not.toContain('secret');
    expect(box.open(a, 'org-key:1:openrouter')).toBe('sk-or-secret');
  });

  it('refuses a value moved to another row', () => {
    const box = createSecretBox(KEY);
    const sealed = box.seal('sk-or-secret', 'org-key:1:openrouter');
    expect(() => box.open(sealed, 'org-key:2:openrouter')).toThrow(/did not open/);
  });

  it('refuses a different key and altered bytes', () => {
    const sealed = createSecretBox(KEY).seal('value', 'c');
    expect(() => createSecretBox(randomBytes(32).toString('hex')).open(sealed, 'c')).toThrow(/did not open/);
    const [v, iv, tag, body] = sealed.split('.') as [string, string, string, string];
    const flipped = Buffer.from(body, 'base64url');
    flipped[0] = flipped[0]! ^ 1;
    expect(() => createSecretBox(KEY).open([v, iv, tag, flipped.toString('base64url')].join('.'), 'c')).toThrow(/did not open/);
  });

  it('refuses a truncated authentication tag', () => {
    const box = createSecretBox(KEY);
    const [v, iv, tag, body] = box.seal('value', 'c').split('.') as [string, string, string, string];
    const short = Buffer.from(tag, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => box.open([v, iv, short, body].join('.'), 'c')).toThrow(/unknown format/);
  });

  it('is off without a key and refuses a malformed one', () => {
    expect(secretBoxFromEnv({})).toBeNull();
    expect(secretBoxFromEnv({ CORELLIA_SECRET_KEY: ' ' })).toBeNull();
    expect(() => secretBoxFromEnv({ CORELLIA_SECRET_KEY: 'short' })).toThrow(/32 bytes/);
  });
});
