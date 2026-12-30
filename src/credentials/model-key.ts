/**
 * Whose model key a job runs on: the org's own, else the operator's free of
 * charge if a factory admin allowed it, else the operator's at the org's expense
 * if it has a payment method on file (ADR-063), else none and the job does not
 * run.
 *
 * An org with a key of its own is never moved onto the operator's: not when the
 * key is of the wrong kind, and not when it later fails. So it is never billed,
 * and neither is an org the operator lets run for free.
 */

import { MODEL_PROVIDERS, REQUIRED_KEY } from '../brains/model-env.js';
import type { BilledTerms, ModelCredential } from '../contract/credentials.js';
import type { BillingStanding } from './billing-standing.js';
import { CredentialRefusal } from './refusal.js';
import type { OrgModelKey, OrgRecord } from './sealed-store.js';

const PROVIDER_OF_REQUIRED_KEY = Object.keys(MODEL_PROVIDERS).find((name) => MODEL_PROVIDERS[name]!.env === REQUIRED_KEY)!;

/** What decides an org's key. An org whose billing standing is not given is on a deployment that takes no payments. */
export type KeyedOrg = Pick<OrgRecord, 'login' | 'houseKeyAllowed'> & Partial<Pick<OrgRecord, 'billing'>>;

export type KeyChoice = { source: 'org' } | { source: 'house'; billed: BilledTerms | null } | { problem: string };

/**
 * Which key the jobs of an org that has stored one for each of `providers` run
 * on, or why they may not run. The control plane asks before queueing a job and
 * the worker before running it, so the two never disagree about who may spend
 * what.
 */
export function modelKeyChoice(org: KeyedOrg, providers: readonly string[]): KeyChoice {
  if (providers.includes(PROVIDER_OF_REQUIRED_KEY)) return { source: 'org' };
  if (providers.length > 0) {
    return { problem: `${org.login} has a model API key, but not the OpenRouter key every job needs: an admin of ${org.login} can add one in the org's settings` };
  }
  if (org.houseKeyAllowed) return { source: 'house', billed: null };
  const billing = org.billing ?? { state: 'off' };
  return billing.state === 'ready' ? { source: 'house', billed: billing.terms } : { problem: noKey(org.login, billing) };
}

/** Why the org may not run a job, or null when it may. */
export function modelKeyProblem(org: KeyedOrg, providers: readonly string[]): string | null {
  const choice = modelKeyChoice(org, providers);
  return 'problem' in choice ? choice.problem : null;
}

function noKey(login: string, billing: Exclude<BillingStanding, { state: 'ready' }>): string {
  if (billing.state === 'stopped') {
    return `${login} pays for the factory's model key, but ${billing.reason}: an admin of ${login} can put that right in the org's billing settings`;
  }
  const payment = billing.state === 'unset' ? ' or a payment method' : '';
  return `${login} has no model API key: an admin of ${login} can add an OpenRouter key${payment} in the org's settings, or a factory admin can let the org use the factory's key`;
}

export function chooseModelKey(
  org: OrgRecord,
  orgKeys: readonly OrgModelKey[],
  houseKeys: Readonly<Record<string, string>>,
): ModelCredential {
  const choice = modelKeyChoice(org, orgKeys.map((k) => k.provider));
  if ('problem' in choice) throw new CredentialRefusal(choice.problem);
  return choice.source === 'org' ? onOrgKeys(orgKeys) : onHouseKeys(org, houseKeys, choice.billed);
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

/**
 * A billed job gets only the key whose provider reports what each call cost.
 * On any other, its spend could be capped but not charged for.
 */
function onHouseKeys(org: OrgRecord, houseKeys: Readonly<Record<string, string>>, billed: BilledTerms | null): ModelCredential {
  const required = houseKeys[REQUIRED_KEY];
  if (required === undefined) {
    throw new CredentialRefusal(
      `${org.login} may use the factory's model key, but the factory has none: set ${REQUIRED_KEY} on the worker's host, or add an OpenRouter key in the org's settings`,
    );
  }
  if (billed === null) return { source: 'house', keyId: null, env: { ...houseKeys } };
  return { source: 'house', keyId: null, env: { [REQUIRED_KEY]: required }, billed };
}
