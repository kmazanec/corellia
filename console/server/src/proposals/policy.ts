/**
 * What the operator lets start without a person, from the control plane's
 * environment. Unset means nothing does.
 */

import type { TriagePolicy } from '../factory.js';
import { parseRepoSlug, repoKey } from '../identity/repo-slug.js';

export const AUTO_REFRESH_ENV = 'CORELLIA_AUTO_REFRESH_REPOS';

export function policyFromEnv(env: Readonly<Record<string, string | undefined>>): TriagePolicy {
  const listed = (env[AUTO_REFRESH_ENV] ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '');
  const malformed = listed.filter((slug) => parseRepoSlug(slug) === null);
  if (malformed.length > 0) throw new Error(`${AUTO_REFRESH_ENV} takes owner/name repos separated by commas, not "${malformed[0]}"`);
  const allowed = new Set(listed.map(repoKey));
  return { refreshesItself: (repo) => allowed.has(repoKey(repo)) };
}
