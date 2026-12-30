import { describe, it, expect } from 'vitest';

import { findSecretValues, maskSecretValues, type SecretScanOptions } from '../../src/library/secret-values.js';

/** Real-shaped values are generated here, so this file itself carries none. */
function randomText(length: number, alphabet: string, seed = 7): string {
  let state = seed;
  let text = '';
  for (let i = 0; i < length; i++) {
    state = (state * 1103515245 + 12345) % 2147483648;
    text += alphabet[Math.floor((state / 2147483648) * alphabet.length)];
  }
  return text;
}
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const VALUE = randomText(32, BASE62);

const SOURCE: SecretScanOptions = { unquotedValues: false };

function kinds(text: string, options?: SecretScanOptions): string[] {
  return findSecretValues(text, options)
    .filter((match) => match.plausible)
    .map((match) => match.kind);
}

describe('secret values that are reported', () => {
  it.each([
    ['provider-prefixed key', `sk-${VALUE}`],
    ['provider-prefixed key', `sk-proj-${VALUE}`],
    ['AWS access key id', `AKIA${randomText(16, UPPER)}`],
    ['GitHub token', `ghp_${randomText(36, BASE62)}`],
    ['GitHub token', `github_pat_${randomText(40, BASE62)}`],
    ['Slack token', `xoxb-${randomText(24, '0123456789')}-${VALUE}`],
    ['Google API key', `AIza${randomText(35, BASE62)}`],
    ['JWT', `eyJhbGciOiJIUzI1NiJ9.${Buffer.from('{"sub":"4417","token_use":"access"}').toString('base64url')}.${VALUE}`],
    ['PEM private key', `-----BEGIN RSA PRIVATE KEY-----\n${randomText(64, BASE62)}\n-----END RSA PRIVATE KEY-----`],
  ])('%s, wherever it sits', (kind, value) => {
    expect(kinds(`see ${value}`, SOURCE)).toEqual([kind]);
    expect(kinds(`see ${value}`, { ...SOURCE, testCode: true })).toEqual([kind]);
  });

  it.each([
    ['a quoted assignment', `const dbPassword = '${VALUE}';`],
    ['an object property', `  "client_secret": "${VALUE}",`],
    ['a typed declaration', `const apiKey: string = "${VALUE}";`],
    ['a bearer header', `headers: { Authorization: 'Bearer ${VALUE}' }`],
    ['a password in a URL', `connect('postgres://app:${VALUE}@db.internal/app')`],
    ['a short human password', `password: 'Tr0ub4dor&3'`],
  ])('%s in source', (_label, line) => {
    expect(kinds(line, SOURCE)).toHaveLength(1);
  });

  it('reads an unquoted value as a value in env files and as an expression in source', () => {
    expect(kinds(`SESSION_SECRET=${VALUE}`)).toEqual(['secret assignment']);
    expect(kinds('sessionSecret = hash4u2x9Value', SOURCE)).toEqual([]);
  });

  it('gives the line and span of the value', () => {
    const text = `a\nb\napiKey: "${VALUE}"`;
    const [match] = findSecretValues(text, SOURCE);
    expect(match!.line).toBe(3);
    expect(text.slice(match!.start, match!.end)).toBe(VALUE);
  });
});

describe('text that is not reported', () => {
  it.each([
    ['an env read', 'const token = process.env.GITHUB_TOKEN ?? "";'],
    ['an env-var name', "secret: 'STRIPE_SECRET_KEY'"],
    ['a vault path', 'password: vault:secret/data/payments#password'],
    ['a secret-manager reference', "apiKey: 'op://team/payments/api-key-2'"],
    ['a template slot', 'password: ${{ secrets.DB_PASSWORD_2 }}'],
    ['an angle-bracket placeholder', 'API_KEY=<your-key-goes-here-1>'],
    ['a type', 'password: string; token: SessionToken2;'],
    ['a name that only contains a secret noun', `passwordField: 'login-form-9x7Q2k'`],
    ['a git SHA', 'token: goal, sha: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432"'],
    ['a UUID', "id: '3f2b8c1e-7a4d-4e6b-9c0f-5d1a2b3c4e5f'"],
    ['a lockfile integrity hash', `"integrity": "sha512-${randomText(86, BASE62)}=="`],
    ['a base64 image', `apiKeyIcon: "data:image/png;base64,${randomText(200, BASE62)}"`],
    ['a mention of the key format', "if (pem.startsWith('-----BEGIN PRIVATE KEY-----')) return;"],
  ])('%s', (_label, text) => {
    expect(kinds(text)).toEqual([]);
  });

  it('a token that says it is fake, which the match still records as implausible', () => {
    const text = "process.env['GITHUB_TOKEN'] = 'ghp_FAKESECRETTOKEN99999999999';";
    expect(kinds(text)).toEqual([]);
    expect(findSecretValues(text)).toMatchObject([{ kind: 'GitHub token', plausible: false }]);
  });

  it('a short invented password in test code only', () => {
    expect(kinds("password: 'hunter2x9'", { ...SOURCE, testCode: true })).toEqual([]);
    expect(kinds("password: 'hunter2x9'", SOURCE)).toEqual(['secret assignment']);
  });
});

it('masks values in place and leaves the rest of the text alone', () => {
  expect(maskSecretValues(`curl -H 'Authorization: Bearer ${VALUE}' https://api.internal`)).toBe(
    "curl -H 'Authorization: Bearer [bearer token withheld]' https://api.internal",
  );
});
