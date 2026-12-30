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

export function chooseModelKey(
  org: OrgRecord,
  orgKeys: readonly OrgModelKey[],
  houseKeys: Readonly<Record<string, string>>,
): ModelCredential {
  return orgKeys.length > 0 ? onOrgKeys(org, orgKeys) : onHouseKeys(org, houseKeys);
}

function onOrgKeys(org: OrgRecord, orgKeys: readonly OrgModelKey[]): ModelCredential {
  const env: Record<string, string> = {};
  let keyId: string | null = null;
  for (const { provider, keyId: id, key } of orgKeys) {
    const name = MODEL_PROVIDERS[provider]?.env;
    if (name === undefined) continue;
    env[name] = key;
    if (name === REQUIRED_KEY) keyId = id;
  }
  if (keyId === null) {
    throw new CredentialRefusal(`${org.login} has a model API key, but not the OpenRouter key every job needs: add one in the org's settings`);
  }
  return { source: 'org', keyId, env };
}

function onHouseKeys(org: OrgRecord, houseKeys: Readonly<Record<string, string>>): ModelCredential {
  if (!org.houseKeyAllowed) {
    throw new CredentialRefusal(
      `${org.login} has no model API key: add an OpenRouter key in the org's settings, or ask a factory admin to let the org use the factory's key`,
    );
  }
  if (houseKeys[REQUIRED_KEY] === undefined) {
    throw new CredentialRefusal(
      `${org.login} may use the factory's model key, but the factory has none: set ${REQUIRED_KEY} on the worker's host, or add an OpenRouter key in the org's settings`,
    );
  }
  return { source: 'house', keyId: null, env: { ...houseKeys } };
}
