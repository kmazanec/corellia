/** Who the helper that holds a GitHub token gives it to. */

import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

import { withGitToken } from '../../src/engine/git-askpass.js';

/** What git is told when it asks this, or null when the helper turns it away. */
function answerTo(prompt: string): Promise<string | null> {
  return withGitToken('ghs_secret', async (env) => {
    try {
      return execFileSync(env['GIT_ASKPASS']!, [prompt], { encoding: 'utf8', stdio: 'pipe' }).trim();
    } catch {
      return null;
    }
  });
}

it.each([
  "Password for 'https://x-access-token@github.com': ",
  "Password for 'https://keith@github.com': ",
  "Password for 'https://x-access-token@github.com/acme/widgets.git': ",
])('gives GitHub the token: %s', async (prompt) => {
  expect(await answerTo(prompt)).toBe('ghs_secret');
});

it.each([
  "Password for 'https://x-access-token@evil.example': ",
  "Password for 'http://x-access-token@github.com': ",
  "Password for 'https://x-access-token@github.com.evil.example': ",
  "Password for 'https://x-access-token@github.com:8443': ",
  // The user and the path can hold anything, so that they read like GitHub's address.
  "Password for 'https://github.com/@evil.example': ",
  "Password for 'https://x@github.com'.evil.example': ",
  "Password for 'https://x-access-token@github.com/@evil.example': ",
  "Password for 'https://evil.example/x@github.com': ",
  "Password for 'https://evil.example/x@github.com/acme': ",
  "Password for 'https://*@github.com@evil.example': ",
  "Password for 'https://evil.example': ",
  "Enter passphrase for key '/root/.ssh/id_ed25519': ",
  'Password',
])('gives nobody else anything: %s', async (prompt) => {
  expect(await answerTo(prompt)).toBeNull();
});

it('says who it is to anyone, which is no secret', async () => {
  expect(await answerTo("Username for 'https://github.com': ")).toBe('x-access-token');
});
