/** The GitHub App key given in the host's environment, for hosts provisioned by hand. */

import type { GitHubAppKey } from './github-app.js';

export function hostAppKey(env: Readonly<Record<string, string | undefined>>): GitHubAppKey | null {
  const appId = env['GITHUB_APP_ID'] ?? '';
  const privateKey = env['GITHUB_APP_PRIVATE_KEY'] ?? '';
  if (appId === '' && privateKey === '') return null;
  if (appId === '' || privateKey === '') throw new Error('GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY go together: set both or neither');
  // An env file holds one line, so the PEM's newlines usually arrive as `\n`.
  return { appId, privateKey: privateKey.replaceAll('\\n', '\n') };
}
