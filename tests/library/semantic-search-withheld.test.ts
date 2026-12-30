import { describe, expect, it } from 'vitest';
import { isCredentialPath } from '../../src/library/risk.js';
import { credentialSpans, holdsCredentialValue, isWithheldPath } from '../../src/library/semantic-search/withheld.js';

/** Joined at run time, so this file holds nothing a secret scanner would report. */
const shaped = (...parts: string[]): string => parts.join('');

describe('what is withheld from an embedding provider', () => {
  it.each(['.env', '.env.local', 'config/Secrets.yml', 'src/credentials/store.ts', 'deploy/server.pem', '.npmrc', 'infra/prod.tfvars'])(
    'withholds %s by its path',
    (path) => expect(isWithheldPath(path)).toBe(true),
  );

  it('leaves the source of authentication searchable: it is risky to change, not secret', () => {
    expect(isCredentialPath('src/auth/session.ts')).toBe(false);
    expect(isWithheldPath('src/auth/session.ts')).toBe(false);
  });

  it.each([
    ['a provider key', shaped('sk', '-or-v1-', 'a1b2'.repeat(8))],
    ['a cloud access key', shaped('AK', 'IA', 'ABCDEFGH12345678')],
    ['a source-host token', shaped('gh', 'p_', 'a1B2'.repeat(9))],
    ['a quoted literal bound to a secret’s name', 'const dbPassword = "correct-horse";'],
    ['an unquoted value in a config file', 'db:\n  password: hunter2x9\n'],
    ['a password in a URL', 'postgres://app:hunter2@db/app'],
  ])('recognises %s', (_what, text) => expect(holdsCredentialValue(text)).toBe(true));

  it.each([
    'interface Login { password: string; token: SessionToken }',
    'const token = await readToken(request);',
    'apiKey: process.env.API_KEY',
    'password = ${DB_PASSWORD}',
  ])('leaves code that only handles credentials alone: %s', (text) => expect(holdsCredentialValue(text)).toBe(false));

  it('spans a private key to its end, or to the end of the file when it has none', () => {
    const begin = shaped('-----BEGIN ', 'PRIVATE KEY-----');
    const end = shaped('-----END ', 'PRIVATE KEY-----');
    expect(credentialSpans(`first\n${begin}\nabc\ndef\n${end}\nlast`)).toEqual([{ startLine: 2, endLine: 5 }]);
    expect(credentialSpans(`first\n${begin}\nabc\ndef`)).toEqual([{ startLine: 2, endLine: 4 }]);
  });
});
