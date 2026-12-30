/**
 * Whose model key a job runs on: the org's own, else the operator's if a
 * factory admin allowed it, else none and the job does not run.
 *
 * An org with a key of its own is never moved onto the operator's: not when the
 * key is of the wrong kind, and not when it later fails.
 */

import { MODEL_PROVIDERS, REQUIRED_KEY } from '../brains/model-env.js';
import type { ModelCredential } from '../contract/credentials.js';
import { CredentialRefusal } from './refusal.js';
import type { OrgModelKey, OrgRecord } from './sealed-store.js';

const PROVIDER_OF_REQUIRED_KEY = Object.keys(MODEL_PROVIDERS).find((name) => MODEL_PROVIDERS[name]!.env === REQUIRED_KEY)!;

/**
 * Why an org that has stored a key for each of `providers` may not run a job, or
 * null when it may. The control plane asks before queueing one and the worker
 * before running it, so the two never disagree about who may spend what.
 */
export function modelKeyProblem(org: Pick<OrgRecord, 'login' | 'houseKeyAllowed'>, providers: readonly string[]): string | null {
  if (providers.includes(PROVIDER_OF_REQUIRED_KEY)) return null;
  if (providers.length > 0) {
    return `${org.login} has a model API key, but not the OpenRouter key every job needs: an admin of ${org.login} can add one in the org's settings`;
  }
  if (org.houseKeyAllowed) return null;
  return `${org.login} has no model API key: an admin of ${org.login} can add an OpenRouter key in the org's settings, or a factory admin can let the org use the factory's key`;
}

export function chooseModelKey(
  org: OrgRecord,
  orgKeys: readonly OrgModelKey[],
  houseKeys: Readonly<Record<string, string>>,
): ModelCredential {
  const problem = modelKeyProblem(org, orgKeys.map((k) => k.provider));
  if (problem !== null) throw new CredentialRefusal(problem);
  return orgKeys.length > 0 ? onOrgKeys(orgKeys) : onHouseKeys(org, houseKeys);
}

function onOrgKeys(orgKeys: readonly OrgModelKey[]): ModelCredential {
  const env: Record<string, string> = {};
  let keyId: string | null = null;
  for (const { provider, keyId: id, key } of orgKeys) {
    const name = MODEL_PROVIDERS[provider]?.env;
    if (name === undefined) continue;
    env[name] = key;
    if (name === REQUIRED_KEY) keyId = id;
  }
  return { source: 'org', keyId, env };
}

function onHouseKeys(org: OrgRecord, houseKeys: Readonly<Record<string, string>>): ModelCredential {
  if (houseKeys[REQUIRED_KEY] === undefined) {
    throw new CredentialRefusal(
      `${org.login} may use the factory's model key, but the factory has none: set ${REQUIRED_KEY} on the worker's host, or add an OpenRouter key in the org's settings`,
    );
  }
  return { source: 'house', keyId: null, env: { ...houseKeys } };
}
