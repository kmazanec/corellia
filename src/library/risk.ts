/**
 * Risk classification: computes the blast-radius band for a goal instance from
 * its declared scope crossed with sensitivity facts drawn from project knowledge.
 *
 * Risk is an instance property, not a type property. `modify-code` touching
 * `auth.py` is not the same goal as `modify-code` touching a README — only the
 * instance knows its actual reach.
 */

import type { RiskClass, SensitivityFact } from '../contract/risk.js';
import { containsWords, wordsOf } from './words.js';

/**
 * Classify the highest risk among all sensitivity facts whose pattern matches any
 * path in `paths` (see {@link pathMatchesPattern}).
 *
 * Empty `paths` or no matching fact → `'low'` (fail-safe: absent scope is not
 * high-risk, it is unknown scope).
 */
export function classifyRisk(paths: string[], facts: SensitivityFact[]): RiskClass {
  if (paths.length === 0 || facts.length === 0) return 'low';

  const riskOrder: Record<RiskClass, number> = { low: 0, medium: 1, high: 2 };
  let highest: RiskClass = 'low';

  for (const fact of facts) {
    for (const path of paths) {
      if (pathMatchesPattern(path, fact.pattern)) {
        if (riskOrder[fact.risk] > riskOrder[highest]) {
          highest = fact.risk;
        }
        // Short-circuit: already at the ceiling
        if (highest === 'high') return 'high';
      }
    }
  }

  return highest;
}

/** The paths that are high risk on their own: what an authority gate asks about. */
export function highRiskPaths(paths: readonly string[], facts: readonly SensitivityFact[]): string[] {
  return paths.filter((path) => classifyRisk([path], [...facts]) === 'high');
}

/**
 * Match a pattern against a path by its segments and words, so a pattern never
 * matches part of a longer word: `auth` matches `src/auth/`, `auth-service/`, and
 * `UserAuth.ts`, but not `author/`.
 *
 * - `src/auth/**`, `.github/`: consecutive whole segments, at any depth. A `*`
 *   segment matches any one segment.
 * - `auth`, `.env`: whole words within a segment, singular or plural.
 * - `authoriz*`: any word starting with the stem.
 */
function pathMatchesPattern(path: string, pattern: string): boolean {
  if (pattern.includes('/')) return hasSegments(path, pattern);
  if (pattern.endsWith('*')) {
    const stem = pattern.slice(0, -1).toLowerCase();
    return stem.length > 0 && wordsOf(path).some((word) => word.startsWith(stem));
  }
  return containsWords(path, pattern);
}

function hasSegments(path: string, pattern: string): boolean {
  const wanted = pattern.split('/').filter((segment) => segment !== '' && segment !== '**');
  const segments = path.split('/').filter((segment) => segment !== '');
  if (wanted.length === 0) return false;
  return segments.some((_, start) =>
    wanted.every((want, offset) => {
      const segment = segments[start + offset];
      return segment !== undefined && (want === '*' || want === segment);
    }),
  );
}

/** Paths presumed to hold live credentials, whatever else they hold. */
const CREDENTIAL_PATHS: SensitivityFact[] = [
  {
    pattern: '.env',
    reason: 'Environment files routinely contain live secrets.',
    risk: 'high',
  },
  {
    pattern: 'secret',
    reason: 'Paths containing "secret" are presumed to carry credentials.',
    risk: 'high',
  },
  {
    pattern: 'credential',
    reason: 'Credential files carry authentication material.',
    risk: 'high',
  },
  {
    pattern: 'key',
    reason: 'Paths containing "key" may hold API keys or private keys.',
    risk: 'high',
  },
  ...['apikey', 'keystore', 'keychain', 'keyring', 'keypair'].map(
    (pattern): SensitivityFact => ({
      pattern,
      reason: 'Key stores hold API keys or private keys.',
      risk: 'high',
    }),
  ),
];

/**
 * Whether a path is presumed to hold credentials, wherever a credential word
 * appears in it. For callers that would send file content somewhere, so it errs
 * toward yes: `monkey.ts` is flagged, and that costs less than missing
 * `prodkeys.json`.
 */
export function isCredentialPath(path: string): boolean {
  const lowered = path.toLowerCase();
  return CREDENTIAL_PATHS.some((fact) => lowered.includes(fact.pattern));
}

/**
 * Sensible project-agnostic defaults covering the surfaces most likely to carry
 * authority-gap risk. Projects supply their own facts on top of these; these
 * cover the common cases that every project inherits unless overridden.
 */
export const DEFAULT_SENSITIVITY: SensitivityFact[] = [
  {
    pattern: 'auth',
    reason: 'Authentication paths carry identity and session risk.',
    risk: 'high',
  },
  ...['oauth', 'authn', 'authz', 'authority', 'authenticat*', 'authoriz*', 'authoris*'].map(
    (pattern): SensitivityFact => ({
      pattern,
      reason: 'Authentication and authorization paths carry identity and access risk.',
      risk: 'high',
    }),
  ),
  ...CREDENTIAL_PATHS,
  {
    pattern: 'migration',
    reason: 'Database migrations are irreversible and affect shared data.',
    risk: 'high',
  },
  {
    pattern: '.github/',
    reason: 'CI/CD workflows control deployment pipelines.',
    risk: 'medium',
  },
  {
    pattern: 'deploy*',
    reason: 'Deployment configuration controls production environments.',
    risk: 'medium',
  },
];
